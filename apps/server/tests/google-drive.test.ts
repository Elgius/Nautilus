import { expect, test, spyOn } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../src/index'
import type { Database } from '../src/db'
import { googleDrive } from '../src/google-drive'

const origin = 'http://localhost:3000'
const scope = 'https://www.googleapis.com/auth/drive.file'
function setup() {
  let pending: { id: string; identifier: string; value: string } | undefined
  type Account = { id: string; userId: string; googleUserId: string | null; refreshToken: string; email: string }
  const accounts: Account[] = []
  const match = (where: Partial<Account>) => (row: Account) =>
    Object.entries(where).every(([key, value]) => row[key as keyof Account] === value)
  const db = {
    verification: {
      create({ data }: { data: typeof pending }) { pending = data },
      findFirst({ where }: { where: { id: string; identifier: string } }) {
        return pending && pending.id === where.id && pending.identifier === where.identifier ? pending : null
      },
      deleteMany() { const count = Number(!!pending); pending = undefined; return { count } },
    },
    driveConnection: {
      findFirst({ where }: { where: Partial<Account> }) { return accounts.find(match(where)) },
      findMany({ where, select }: { where: Partial<Account>; select: Record<string, boolean> }) {
        return accounts.filter(match(where)).map(row => Object.fromEntries(Object.entries(row).filter(([key]) => select[key])))
      },
      upsert({ create, where }: { create: Account; where: { userId_googleUserId: Partial<Account> } }) {
        const current = accounts.find(match(where.userId_googleUserId))
        if (current) Object.assign(current, create)
        else accounts.push({ ...create, id: 'c' + accounts.length })
      },
      updateMany({ where, data }: { where: Partial<Account>; data: Partial<Account> }) {
        for (const row of accounts.filter(match(where))) Object.assign(row, data)
      },
      deleteMany({ where }: { where: Partial<Account> }) {
        const index = accounts.findIndex(match(where))
        if (index >= 0) accounts.splice(index, 1)
        return { count: Number(index >= 0) }
      },
    },
  } as unknown as Database
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('session', { user: { id: c.req.header('user') || 'member' }, session: { id: c.req.header('session') || 'session1' } } as AppEnv['Variables']['session'])
    await next()
  })
  app.route('/api/google', googleDrive)
  const env = { WEB_ORIGIN: origin, BETTER_AUTH_SECRET: 'test-secret', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_PICKER_API_KEY: 'picker', GOOGLE_CLOUD_PROJECT_NUMBER: '123' }
  const request = (path: string, method = 'GET', headers = {}, data?: unknown) => app.request(origin + '/api/google/' + path, { method, headers: { origin, ...headers }, body: JSON.stringify(data) }, env)
  return { request, accounts, token: () => accounts[0]?.refreshToken }
}

test('Google connection rejects foreign origins and binds single-use PKCE state to the session', async () => {
  const { request, token } = setup()
  expect((await request('connect', 'POST', { origin: 'https://other.example' })).status).toBe(403)
  expect((await request('connections/c0/picker', 'POST')).status).toBe(404)
  const auth = new URL((await (await request('connect', 'POST')).json() as { url: string }).url)
  expect(auth.searchParams.get('redirect_uri')).toBe(origin + '/api/google/callback')
  expect(auth.searchParams.get('scope')).toBe(scope)
  expect(auth.searchParams.has('client_secret')).toBe(false)
  const callback = 'callback?code=example&state=' + auth.searchParams.get('state')
  const calls: URLSearchParams[] = []
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (_: unknown, init?: RequestInit) => {
    if (String(_).includes('/about?')) return Response.json({ user: { permissionId: 'google', emailAddress: 'a@example.org' } })
    calls.push(init?.body as URLSearchParams)
    return Response.json(calls.length === 1 ? { refresh_token: 'private-refresh', access_token: 'temporary', scope } : { access_token: 'fresh' })
  }) as typeof fetch)
  try {
    await request(callback, 'GET', { session: 'different' })
    expect(calls).toHaveLength(0)
    await request(callback)
    await request(callback)
    expect(calls).toHaveLength(1)
    const verifier = calls[0].get('code_verifier')!
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    expect(Buffer.from(digest).toString('base64url')).toBe(auth.searchParams.get('code_challenge')!)
    expect(token()).toBeTruthy()
    expect(token()).not.toContain('private-refresh')
    expect(await (await request('connections')).json()).toEqual({ connections: [{ id: 'c0', email: 'a@example.org', displayName: null }] })
    expect(await (await request('connections/c0/picker', 'POST')).json()).toEqual({ key: 'picker', appId: '123', token: 'fresh' })
    expect(calls[1].get('refresh_token')).toBe('private-refresh')
    await request('connections/c0', 'DELETE')
    expect(calls[2].get('token')).toBe('private-refresh')
    expect(await (await request('connections')).json()).toEqual({ connections: [] })
  } finally { mock.mockRestore() }
})

test('Drive grants isolate users, connections, sessions, file types and disconnects', async () => {
  const { request, accounts } = setup()
  let google = 'one'
  const reads: string[] = []
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (url: string, init?: RequestInit) => {
    const params = init?.body as URLSearchParams
    if (url.endsWith('/token')) {
      if (params.get('refresh_token')) return Response.json({ access_token: params.get('refresh_token') })
      return Response.json({ refresh_token: google, access_token: google, scope })
    }
    if (url.includes('/about?')) return Response.json({ user: { permissionId: google } })
    if (url.endsWith('/revoke')) return new Response()
    const headers = new Headers(init?.headers)
    expect(headers.get('Authorization')).toBe('Bearer one')
    if (url.includes('/denied?')) return new Response(null, { status: 403 })
    expect(headers.get('X-Goog-Drive-Resource-Keys')).toBe('demo/key')
    reads.push(url)
    if (url.includes('/drive/v3/files/demo?')) return Response.json({ id: 'demo', name: 'Notes', mimeType: 'application/vnd.google-apps.document' })
    return Response.json({ title: 'Notes' })
  }) as typeof fetch)
  async function connect() {
    const { url } = await (await request('connect', 'POST')).json() as { url: string }
    await request('callback?code=demo&state=' + new URL(url).searchParams.get('state'))
  }
  try {
    await connect()
    accounts[0].googleUserId = null
    await connect()
    expect(accounts).toHaveLength(1)
    google = 'two'
    await connect()
    expect(accounts).toHaveLength(2)
    const select = 'connections/c0/files/authorize'
    const preview = 'connections/c0/files/preview'
    const file = { fileId: 'demo', resourceKey: 'key' }
    expect((await request(select, 'POST', { user: 'other' }, file)).status).toBe(404)
    expect((await request('connections/c0', 'DELETE', { user: 'other' })).status).toBe(404)
    expect((await request(select, 'POST', {}, { fileId: 'denied' })).status).toBe(403)
    expect((await request(select, 'POST', {}, { fileId: '../other' })).status).toBe(400)
    const { grant } = await (await request(select, 'POST', {}, file)).json() as { grant: string }
    const data = { grant, action: 'document' }
    expect((await request(preview, 'POST', { user: 'other' }, data)).status).toBe(403)
    expect((await request(preview, 'POST', { session: 'other' }, data)).status).toBe(403)
    expect((await request(preview.replace('c0', 'c1'), 'POST', {}, data)).status).toBe(403)
    expect((await request(preview, 'POST', {}, { ...data, action: 'pdf' })).status).toBe(403)
    expect((await request(preview, 'POST', {}, { ...data, fileId: 'other' })).status).toBe(400)
    expect((await request(preview, 'POST', {}, { ...data, grant: 'forged' })).status).toBe(403)
    expect(reads).toHaveLength(1)
    expect((await request(preview, 'POST', {}, data)).status).toBe(200)
    expect(reads[1]).toBe('https://docs.googleapis.com/v1/documents/demo?includeTabsContent=true')
    await request('connections/c0', 'DELETE')
    expect((await request(preview, 'POST', {}, data)).status).toBe(404)
    expect((await request('connections/c1/picker', 'POST')).status).toBe(200)
  } finally { mock.mockRestore() }
})
