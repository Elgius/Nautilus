import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from './index'

type RequestContext = Context<AppEnv>
const providerId = 'google-drive'
const scope = 'https://www.googleapis.com/auth/drive.file'
const encode = (value: string) => new TextEncoder().encode(value)
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const random = () => crypto.randomUUID() + crypto.randomUUID()

function settings(c: RequestContext) {
  const { GOOGLE_CLIENT_ID: client_id, GOOGLE_CLIENT_SECRET: client_secret, WEB_ORIGIN } = c.env
  if (!client_id || !client_secret) throw new HTTPException(503, { message: 'Google Drive is not configured.' })
  return { client_id, client_secret, redirect_uri: new URL('/api/google/callback', WEB_ORIGIN).href }
}

// Separate the Drive grant from login providers. The existing account table
// enforces one grant per Nautilus user and cascades deletion on account removal.
function identity(c: RequestContext) {
  const userId = c.get('session').user.id
  return { userId, providerId, accountId: userId }
}

async function cipher(c: RequestContext) {
  const material = await crypto.subtle.importKey('raw', encode(c.env.BETTER_AUTH_SECRET), 'HKDF', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: encode('nautilus-google-drive-v1'), info: encode(identity(c).userId),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return {
    async seal(token: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encode(token))
      return base64(new Uint8Array([...iv, ...new Uint8Array(encrypted)]))
    },
    async open(value: string) {
      const bytes = Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12))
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

googleDrive.get('/status', async c => {
  const account = await c.get('db').account.findFirst({ where: identity(c), select: { id: true } })
  return c.json({ connected: !!account })
})

googleDrive.post('/connect', async c => {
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
    const data = { scope, refreshToken: await (await cipher(c)).seal(grant.refresh_token) }
    const { accountId } = identity(c)
    await db.account.upsert({
      where: { providerId_accountId: { providerId, accountId } },
      create: { id: crypto.randomUUID(), ...identity(c), ...data }, update: data,
    })
    return finish(true)
  } catch { return finish(false) }
})

googleDrive.post('/picker', async c => {
  const { GOOGLE_PICKER_API_KEY: key, GOOGLE_CLOUD_PROJECT_NUMBER: appId } = c.env
  if (!key || !appId) throw new HTTPException(503, { message: 'Google Picker is not configured.' })
  const db = c.get('db')
  const account = await db.account.findFirst({ where: identity(c) })
  if (!account?.refreshToken) return c.json({ connected: false })
  const cryptoBox = await cipher(c)
  const grant = await exchange(c, { grant_type: 'refresh_token', refresh_token: await cryptoBox.open(account.refreshToken) })
  const where = { id: account.id, refreshToken: account.refreshToken }
  if (!grant) {
    await db.account.deleteMany({ where })
    return c.json({ connected: false })
  }
  if (grant.refresh_token) {
    await db.account.updateMany({ where, data: { refreshToken: await cryptoBox.seal(grant.refresh_token) } })
  }
  return c.json({ connected: true, key, appId, token: grant.access_token })
})

googleDrive.delete('/connection', async c => {
  const db = c.get('db')
  const where = identity(c)
  await db.verification.deleteMany({ where: { identifier: 'drive:' + c.get('session').session.id } })
  const account = await db.account.findFirst({ where })
  if (account?.refreshToken) {
    await db.account.deleteMany({ where: { ...where, id: account.id, refreshToken: account.refreshToken } })
    try {
      const token = await (await cipher(c)).open(account.refreshToken)
      const result = await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) })
      if (!result.ok) return c.json({ revoked: false })
    } catch { return c.json({ revoked: false }) }
  }
  return c.json({ revoked: true })
})
