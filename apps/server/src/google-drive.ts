import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { authorizeFile, previewFile } from './google-drive-files'
import type { AppEnv } from './index'

type RequestContext = Context<AppEnv>
const scope = 'https://www.googleapis.com/auth/drive.file'
const encode = (value: string) => new TextEncoder().encode(value)
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const random = () => crypto.randomUUID() + crypto.randomUUID()

function settings(c: RequestContext) {
  const { GOOGLE_CLIENT_ID: client_id, GOOGLE_CLIENT_SECRET: client_secret, WEB_ORIGIN } = c.env
  if (!client_id || !client_secret) throw new HTTPException(503, { message: 'Google Drive is not configured.' })
  return { client_id, client_secret, redirect_uri: new URL('/api/google/callback', WEB_ORIGIN).href }
}

async function cipher(c: RequestContext, additionalData?: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encode(c.env.BETTER_AUTH_SECRET), 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: encode('nautilus-google-drive-v1'), info: encode(c.get('session').user.id),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return {
    async seal(token: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', additionalData, iv }, key, encode(token))
      return base64(new Uint8Array([...iv, ...new Uint8Array(encrypted)]))
    },
    async open(value: string) {
      const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', additionalData, iv: bytes.slice(0, 12) }, key, bytes.slice(12))
      return new TextDecoder().decode(clear)
    },
  }
}

async function exchange(c: RequestContext, fields: Record<string, string>) {
  const { client_id, client_secret } = settings(c)
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ client_id, client_secret, ...fields }),
  })
  const body = await response.json<{ access_token?: string; refresh_token?: string; scope?: string; error?: string }>()
  if (!response.ok && body.error === 'invalid_grant') return null
  if (!response.ok || !body.access_token) throw new HTTPException(502, { message: 'Google could not authorize Drive. Try again.' })
  return body
}

export const googleDrive = new Hono<AppEnv>()
googleDrive.use('*', async (c, next) => {
  if (c.req.method !== 'GET' && c.req.header('Origin') !== c.env.WEB_ORIGIN) throw new HTTPException(403)
  await next()
})

async function profile(token: string) {
  const response = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName)', {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'error',
  })
  if (!response.ok) throw new HTTPException(502, { message: 'Could not identify this Google account.' })
  const { user } = await response.json<{ user?: { permissionId?: string; emailAddress?: string; displayName?: string } }>()
  if (!user?.permissionId) throw new HTTPException(502, { message: 'Missing Google account identity.' })
  return { googleUserId: user.permissionId, email: user.emailAddress ?? null, displayName: user.displayName ?? null }
}

function owner(c: RequestContext, id: string) {
  return { id, userId: c.get('session').user.id }
}

async function accessToken(c: RequestContext, id: string) {
  const connections = c.get('db').driveConnection
  const account = await connections.findFirst({ where: owner(c, id) })
  if (!account) throw new HTTPException(404, { message: 'Drive connection not found.' })
  const box = await cipher(c)
  const grant = await exchange(c, { grant_type: 'refresh_token', refresh_token: await box.open(account.refreshToken) })
  const where = { ...owner(c, id), refreshToken: account.refreshToken }
  if (!grant) {
    await connections.deleteMany({ where })
    throw new HTTPException(410, { message: 'Drive access expired. Reconnect in Settings.' })
  }
  if (grant.refresh_token) {
    await connections.updateMany({ where, data: { refreshToken: await box.seal(grant.refresh_token) } })
  }
  return grant.access_token!
}

// Old connections were keyed by Nautilus user. Resolve them before adding another
// grant so reconnecting the same Google account preserves the original row.
async function identifyLegacy(c: RequestContext) {
  const connections = c.get('db').driveConnection
  const legacy = await connections.findFirst({
    where: { userId: c.get('session').user.id, googleUserId: null }, select: { id: true },
  })
  if (!legacy) return
  try {
    const data = await profile(await accessToken(c, legacy.id))
    await connections.updateMany({ where: { ...owner(c, legacy.id), googleUserId: null }, data })
  } catch (error) {
    if (!(error instanceof HTTPException && error.status === 410)) throw error
  }
}

googleDrive.get('/connections', async c => {
  await identifyLegacy(c)
  const connections = await c.get('db').driveConnection.findMany({
    where: { userId: c.get('session').user.id }, orderBy: { createdAt: 'asc' },
    select: { id: true, email: true, displayName: true },
  })
  return c.json({ connections })
})

googleDrive.post('/connect', async c => {
  await identifyLegacy(c)
  const { client_id, redirect_uri } = settings(c)
  const state = random()
  const verifier = random()
  const digest = await crypto.subtle.digest('SHA-256', encode(verifier))
  const challenge = base64(new Uint8Array(digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const identifier = 'drive:' + c.get('session').session.id
  const db = c.get('db')
  await db.verification.deleteMany({ where: { identifier } })
  await db.verification.create({ data: { id: state, identifier, value: verifier, expiresAt: new Date(Date.now() + 600_000) } })
  const params = new URLSearchParams({
    client_id, redirect_uri, state, scope, response_type: 'code', access_type: 'offline',
    prompt: 'consent select_account', code_challenge_method: 'S256', code_challenge: challenge,
  })
  return c.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params })
})

googleDrive.get('/callback', async c => {
  c.header('Referrer-Policy', 'no-referrer')
  const finish = (ok: boolean) => c.html(`<!doctype html><title>Google Drive</title>
    <p>${ok ? 'Google Drive connected.' : 'Google Drive was not connected. Please try again.'} You can close this window.</p>
    <script>new BroadcastChannel('nautilus-drive').postMessage('${ok ? 'connected' : 'cancelled'}');window.close()</script>`)
  const id = c.req.query('state')
  if (!id) return finish(false)
  const db = c.get('db')
  const where = { id, identifier: 'drive:' + c.get('session').session.id, expiresAt: { gt: new Date() } }
  const pending = await db.verification.findFirst({ where })
  if (!pending || !(await db.verification.deleteMany({ where })).count) return finish(false)
  const code = c.req.query('code')
  if (!code) return finish(false)
  try {
    const grant = await exchange(c, { grant_type: 'authorization_code', code, code_verifier: pending.value, redirect_uri: settings(c).redirect_uri })
    if (!grant?.refresh_token || !grant.scope?.split(' ').includes(scope)) return finish(false)
    const userId = c.get('session').user.id
    const account = await profile(grant.access_token!)
    const data = { ...account, refreshToken: await (await cipher(c)).seal(grant.refresh_token) }
    await db.driveConnection.upsert({
      where: { userId_googleUserId: { userId, googleUserId: account.googleUserId } },
      create: { userId, ...data }, update: data,
    })
    return finish(true)
  } catch { return finish(false) }
})

googleDrive.post('/connections/:id/picker', async c => {
  const { GOOGLE_PICKER_API_KEY: key, GOOGLE_CLOUD_PROJECT_NUMBER: appId } = c.env
  if (!key || !appId) throw new HTTPException(503, { message: 'Google Picker is not configured.' })
  return c.json({ key, appId, token: await accessToken(c, c.req.param('id')) })
})

// Authenticated encryption keeps file grants separate from refresh tokens.
// A grant cannot be replayed under a different login session or connection.
async function fileContext(c: RequestContext, id: string) {
  const binding = encode(JSON.stringify(['drive-file-v1', c.get('session').session.id, id]))
  return { box: await cipher(c, binding), token: () => accessToken(c, id) }
}

googleDrive.use('/connections/:id/files/*', bodyLimit({ maxSize: 8192 }))
googleDrive.post('/connections/:id/files/authorize', async c =>
  authorizeFile(c, await fileContext(c, c.req.param('id'))))
googleDrive.post('/connections/:id/files/preview', async c =>
  previewFile(c, await fileContext(c, c.req.param('id'))))

googleDrive.delete('/connections/:id', async c => {
  const connections = c.get('db').driveConnection
  const where = owner(c, c.req.param('id'))
  const account = await connections.findFirst({ where })
  if (!account) throw new HTTPException(404, { message: 'Drive connection not found.' })
  const deleted = await connections.deleteMany({ where: { ...where, refreshToken: account.refreshToken } })
  if (!deleted.count) throw new HTTPException(409, { message: 'Connection changed. Try again.' })
  try {
    const token = await (await cipher(c)).open(account.refreshToken)
    const result = await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) })
    return c.json({ revoked: result.ok })
  } catch { return c.json({ revoked: false }) }
})
