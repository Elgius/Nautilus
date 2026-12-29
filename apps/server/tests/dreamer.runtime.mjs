// Exercise real workerd storage and alarms. The database state machine is covered
// separately against PostgreSQL in knowledge.integration.test.ts.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('..', import.meta.url))
const fixture = `
  export const state = { imports: 0, calls: 0, present: false }
  export const createDatabase = () => ({
    $disconnect: async () => {},
    $executeRaw: async () => { state.imports++ }
  })
  export async function recordPresence() { state.present = true }
  export async function processNext(db, env, userId) {
    if (userId !== 'test') throw new Error('Incorrect alarm owner')
    state.calls++
  }
  export const nextWake = async () => state.calls < 2 ? new Date() : undefined
`
const bundle = await build({
  stdin: { contents: `
    import { Dreamer } from './src/knowledge/dreamer/worker'
    import { state } from 'fixture'
    export class TestDreamer extends Dreamer {
      async fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/legacy') {
          await this.ctx.storage.put('review:old', {turn:{userId:'test',roomId:null,turnId:'old',organizationId:'org'}})
          await this.ctx.storage.setAlarm(Date.now() + 60_000)
          return new Response(null, {status:204})
        }
        if (path === '/stats') return Response.json({...state, alarm:await this.ctx.storage.getAlarm(), legacy:(await this.ctx.storage.list({prefix:'review:'})).size})
        return super.fetch(request)
      }
    }
    export default { fetch(request, env) { return env.DREAMER.get(env.DREAMER.idFromName('test')).fetch(request) } }
  `, resolveDir: root, loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', external: ['cloudflare:workers'],
  plugins: [{ name: 'dreamer-test', setup(builder) {
    builder.onResolve({ filter: /^(fixture|\.\/review|\.\/presence|\.\/queue|\.\.\/\.\.\/db)$/ }, () => ({ path: 'fixture', namespace: 'dreamer-test' }))
    builder.onLoad({ filter: /.*/, namespace: 'dreamer-test' }, () => ({ contents: fixture, loader: 'ts' }))
  } }],
})
const mf = new Miniflare({ workers: [{ config: {
  name: 'dreamer-test', compatibilityDate: '2026-10-24', compatibilityFlags: ['nodejs_compat'],
  manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: bundle.outputFiles[0].text } } },
  exports: { TestDreamer: { type: 'durable-object', storage: 'sqlite' } },
  env: { DREAMER: { type: 'durable-object', worker: 'dreamer-test', exportName: 'TestDreamer' } },
} }] })
const send = path => mf.dispatchFetch('https://dreamer.test/' + path, { method: 'POST', body: JSON.stringify({ userId: 'test', active: true, sequence: 1 }) })
try {
  await send('legacy')
  assert.equal((await send('presence')).status, 204)
  assert.equal((await send('turn')).status, 202)
  const deadline = Date.now() + 6000
  let stats
  do {
    await new Promise(resolve => setTimeout(resolve, 50))
    stats = await (await send('stats')).json()
  } while (stats.calls < 2 && Date.now() < deadline)
  assert.deepEqual(stats, { imports: 1, calls: 2, present: true, legacy: 0, alarm: null })
  console.log('Dreamer recovered legacy work, advanced the alarm and drained both batches.')
} finally { await mf.dispose() }
