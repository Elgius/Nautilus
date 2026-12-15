import { expect, test, spyOn } from 'bun:test'
import { Hono } from 'hono'
import type { AppEnv } from '../src/index'
import type { Database } from '../src/db'
import { googleDrive } from '../src/google-drive'

const origin = 'http://localhost:3000'
const scope = 'https://www.googleapis.com/auth/drive.file'
function setup() {
  let pending: { id: string; identifier: string; value: string } | undefined
  let account: { id: string; refreshToken: string } | undefined
  const db = {
    verification: {
      create({ data }: { data: typeof pending }) { pending = data },
      findFirst({ where }: { where: { id: string; identifier: string } }) {
        return pending && pending.id === where.id && pending.identifier === where.identifier ? pending : null
      },
      deleteMany() { const count = Number(!!pending); pending = undefined; return { count } },
    },
    account: {
      findFirst() { return account },
      upsert({ create }: { create: typeof account }) { account = create },
      deleteMany() { account = undefined },
    },
  } as unknown as Database
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('session', { user: { id: 'member' }, session: { id: c.req.header('session') || 'session1' } } as AppEnv['Variables']['session'])
    await next()
  })
  app.route('/api/google', googleDrive)
  const env = { WEB_ORIGIN: origin, BETTER_AUTH_SECRET: 'test-secret', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_PICKER_API_KEY: 'picker', GOOGLE_CLOUD_PROJECT_NUMBER: '123' }
  const request = (path: string, method = 'GET', headers = {}) => app.request(origin + '/api/google/' + path, { method, headers: { origin, ...headers } }, env)
  return { request, token: () => account?.refreshToken }
}

test('Google connection rejects foreign origins and binds single-use PKCE state to the session', async () => {
  const { request, token } = setup()
  expect((await request('connect', 'POST', { origin: 'https://other.example' })).status).toBe(403)
  expect((await request('picker', 'POST')).status).toBe(200)
  const auth = new URL((await (await request('connect', 'POST')).json() as { url: string }).url)
  expect(auth.searchParams.get('redirect_uri')).toBe(origin + '/api/google/callback')
  expect(auth.searchParams.get('scope')).toBe(scope)
  expect(auth.searchParams.has('client_secret')).toBe(false)
  const callback = 'callback?code=example&state=' + auth.searchParams.get('state')
  const calls: URLSearchParams[] = []
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (_: unknown, init?: RequestInit) => {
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
    expect(await (await request('status')).json()).toEqual({ connected: true })
    expect(await (await request('picker', 'POST')).json()).toEqual({ connected: true, key: 'picker', appId: '123', token: 'fresh' })
    expect(calls[1].get('refresh_token')).toBe('private-refresh')
    await request('connection', 'DELETE')
    expect(calls[2].get('token')).toBe('private-refresh')
    expect(await (await request('picker', 'POST')).json()).toEqual({ connected: false })
  } finally { mock.mockRestore() }
})
