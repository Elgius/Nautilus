import { control, controlInput, dashboard } from './dreamer/dashboard'
import { wakeDreamer } from './dreamer/events'
import { correctionSource, undoDreamerCorrection } from './dreamer/review'
import { editMemory, listMemories, memoryEnabled, setMemoryEnabled } from './memory'
import { containsMemorySecret } from './memory-context'
import { dispatchTaggedSources } from './dispatch'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from '../index'
import { knowledgeService, scopeInput } from './service'

export const knowledgeRoutes = new Hono<AppEnv>()
knowledgeRoutes.use('*', bodyLimit({ maxSize: 4096 }))
const service = (c: import('hono').Context<AppEnv>) => knowledgeService(c.get('db'), { organizationId: c.get('organizationId'), userId: c.get('session').user.id })
function scope(value?: string) {
  const parsed = scopeInput.safeParse(value)
  if (!parsed.success) throw new HTTPException(400, { message: 'Choose Personal or Organization knowledge.' })
  return parsed.data
}
async function json(c: import('hono').Context<AppEnv>) {
  return c.req.json<unknown>().catch(() => { throw new HTTPException(400, { message: 'Provide valid JSON.' }) })
}
knowledgeRoutes.get('/', async (c) => {
  const cursor = c.req.query('cursor')
  if (cursor && !z.uuid().safeParse(cursor).success) throw new HTTPException(400, { message: 'Invalid source cursor.' })
  return c.json(await service(c).list(scope(c.req.query('scope')), cursor))
})
const memoryOwner = (c: import('hono').Context<AppEnv>) => ({ organizationId: c.get('organizationId'), userId: c.get('session').user.id })
knowledgeRoutes.get('/dreamer', async (c) => {
  const cursor = c.req.query('cursor')
  if (cursor && !z.uuid().safeParse(cursor).success) throw new HTTPException(400)
  return c.json({ configured: !!c.env.DREAMER, ...await dashboard(c.get('db'), memoryOwner(c), cursor) })
})
knowledgeRoutes.post('/dreamer', async (c) => {
  const input = controlInput.safeParse(await json(c))
  if (!input.success) throw new HTTPException(400, { message: 'Invalid Dreamer settings or action.' })
  const owner = memoryOwner(c)
  const count = await control(c.get('db'), owner, input.data)
  c.executionCtx.waitUntil(wakeDreamer(c.env, owner.userId).catch(() => console.error('Dreamer wake failed. Cron will retry.')))
  return c.json({ count })
})
knowledgeRoutes.get('/dreamer/:id/source', async (c) => {
  const id = z.uuid().safeParse(c.req.param('id'))
  const source = id.success && await correctionSource(c.get('db'), memoryOwner(c), id.data)
  if (!source) throw new HTTPException(404, { message: 'The original message is no longer available.' })
  return c.json(source)
})
knowledgeRoutes.post('/dreamer/:id/undo', async (c) => {
  const id = z.uuid().safeParse(c.req.param('id'))
  if (!id.success || !await undoDreamerCorrection(c.get('db'), memoryOwner(c), id.data)) {
    throw new HTTPException(409, { message: 'This correction is no longer available to undo.' })
  }
  return c.json({ undone: true })
})
const memoryCursor = z.tuple([z.iso.datetime(), z.uuid()])
knowledgeRoutes.get('/memories', async (c) => {
  const raw = c.req.query('cursor')
  const cursor = raw ? memoryCursor.safeParse(raw.split(',')) : undefined
  if (cursor && !cursor.success) throw new HTTPException(400, { message: 'Invalid memory cursor.' })
  const owner = memoryOwner(c), db = c.get('db')
  const [rows, enabled] = await Promise.all([
    listMemories(db, owner, cursor?.data ? { updatedAt: new Date(cursor.data[0]), id: cursor.data[1] } : undefined, 31),
    memoryEnabled(db, owner),
  ])
  return c.json({ enabled, memories: rows.slice(0, 30), nextCursor: rows.length > 30 ? `${rows[29].updatedAt.toISOString()},${rows[29].id}` : null })
})
knowledgeRoutes.patch('/memories', async (c) => {
  const input = z.strictObject({ enabled: z.boolean() }).safeParse(await json(c))
  if (!input.success) throw new HTTPException(400, { message: 'Choose whether to enable personal memory.' })
  await setMemoryEnabled(c.get('db'), memoryOwner(c), input.data.enabled)
  return c.json(input.data)
})
knowledgeRoutes.patch('/memories/:memoryId', async (c) => {
  const input = z.strictObject({ text: z.string().trim().min(1).max(600) }).safeParse(await json(c))
  if (!input.success || containsMemorySecret(input.data.text)) throw new HTTPException(400, { message: 'Enter a memory without credentials, up to 600 characters.' })
  if (!await editMemory(c.get('db'), memoryOwner(c), c.req.param('memoryId'), input.data.text)) throw new HTTPException(404, { message: 'Memory not found.' })
  return c.json({ updated: true })
})
knowledgeRoutes.delete('/memories/:memoryId', async (c) => {
  if (!await editMemory(c.get('db'), memoryOwner(c), c.req.param('memoryId'), null)) throw new HTTPException(404, { message: 'Memory not found.' })
  return c.json({ removed: true })
})
knowledgeRoutes.post('/sources', async (c) => {
  const result = await service(c).tag(await json(c))
  await dispatchTaggedSources(c.get('db'), c.env, { sourceId: result.source.id })
  return c.json(result, 201)
})
knowledgeRoutes.delete('/sources/:sourceId', async (c) => {
  await service(c).remove(scope(c.req.query('scope')), c.req.param('sourceId'))
  return c.json({ removed: true })
})
knowledgeRoutes.get('/sources/:sourceId/history', async (c) => {
  const before = c.req.query('before')
  if (before && (!/^[1-9]\d*$/.test(before) || (!Number.isSafeInteger(Number(before)) || Number(before) > 2_147_483_647))) throw new HTTPException(400, { message: 'Invalid history cursor.' })
  return c.json(await service(c).history(scope(c.req.query('scope')), c.req.param('sourceId'), before ? Number(before) : undefined))
})
knowledgeRoutes.patch('/', async (c) => {
  const parsed = z.strictObject({ scope: scopeInput, enabled: z.boolean() }).safeParse(await json(c))
  if (!parsed.success) throw new HTTPException(400, { message: 'Specify the bucket and whether the agent is enabled.' })
  const base = await service(c).configure(parsed.data.scope, parsed.data.enabled)
  if (base.enabled) await dispatchTaggedSources(c.get('db'), c.env, { knowledgeBaseId: base.id })
  return c.json({ base })
})
knowledgeRoutes.post('/refresh', async (c) => {
  const parsed = z.strictObject({ scope: scopeInput }).safeParse(await json(c))
  if (!parsed.success) throw new HTTPException(400, { message: 'Choose a knowledge bucket.' })
  const knowledgeBaseId = await service(c).refresh(parsed.data.scope)
  await dispatchTaggedSources(c.get('db'), c.env, { knowledgeBaseId })
  return c.json({ queued: true }, 202)
})
