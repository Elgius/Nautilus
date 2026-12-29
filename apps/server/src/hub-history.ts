import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Database } from './db'
import type { AppEnv } from './index'
import type { HubCitation } from '../../../shared/room-chat'
import { accessibleHubDocuments } from './agent-hub/documents'

type Owner = { organizationId: string; userId: string }
export function hubOwner(c: Context<AppEnv>) {
  const userId = c.get('session').user.id
  if (c.req.header('X-Hub-User') !== userId) throw new HTTPException(403, { message: 'Your session changed. Reload the workspace.' })
  return { organizationId: c.get('organizationId'), userId }
}

export const hubIds = z.object({ id: z.uuid(), conversationId: z.uuid() })
const importedTurn = hubIds.extend({
  userId: z.string().min(1),
  agentId: z.string().min(1).max(200), createdAt: z.number().int().min(0).max(8.64e15),
  prompt: z.string().min(1).max(32000), reply: z.string().min(1),
})
const fields = { id: true, conversationId: true, prompt: true, reply: true, documentIds: true, citations: true, unread: true, createdAt: true, conversation: { select: { agentId: true } } } as const
const unavailableReply = 'This answer used saved documents that are no longer available to you.'
type Turn = { id: string; conversationId: string; prompt: string; reply: string; unread: boolean; createdAt: Date;
  conversation: { agentId: string }; documentIds: string[]; citations: unknown }
function present({ createdAt, conversation, documentIds, citations, ...turn }: Turn, readable: Set<string>) {
  const available = documentIds.every((id) => readable.has(id))
  return { ...turn, agentId: conversation.agentId, createdAt: createdAt.getTime(),
    reply: available ? turn.reply : unavailableReply, citations: available && Array.isArray(citations) ? citations as HubCitation[] : [] }
}

export async function savedHubContext(db: Database, owner: Owner, conversationId: string, prompt: string, documentIds: Set<string>) {
  const turns = await db.hubTurn.findMany({ where: { ...owner, conversationId, claimToken: null },
    select: { prompt: true, reply: true, documentIds: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 24 })
  const readable = await accessibleHubDocuments(db, owner, [...new Set(turns.flatMap((turn) => turn.documentIds))])
  const messages: { role: 'assistant' | 'user'; content: string }[] = [{ role: 'user', content: prompt }]
  let length = prompt.length
  for (const turn of turns) {
    const visible = turn.documentIds.every((id) => readable.has(id))
    length += turn.prompt.length + (visible ? turn.reply.length : 0)
    if (length > 32_000) break
    if (visible && turn.reply.trim()) {
      messages.push({ role: 'assistant', content: turn.reply })
      for (const id of turn.documentIds) documentIds.add(id)
    }
    messages.push({ role: 'user', content: turn.prompt })
  }
  return messages.reverse()
}
type InputTurn = { id: string; conversationId: string; agentId: string; prompt: string; reply: string; createdAt?: number }

// A claim and its final reply share the same unique turn key. A crashed worker's
// claim can be taken over after its provider timeout, fenced by a fresh token.
export const generationTimeoutMs = 120_000
export async function reserveTurn(db: Database, owner: Owner, turn: InputTurn, claimToken: string | null) {
  const { id, conversationId, agentId, prompt, reply, createdAt } = turn
  return db.$transaction(async (tx) => {
    const conversation = { ...owner, id: conversationId }
    await tx.hubConversation.createMany({ data: { ...conversation, agentId }, skipDuplicates: true })
    const existing = await tx.hubConversation.findUniqueOrThrow({ where: { organizationId_userId_id: conversation }, select: { agentId: true } })
    if (existing.agentId !== agentId) throw new HTTPException(409, { message: 'Conversation belongs to a different agent.' })
    const key = { ...owner, id }
    const inserted = await tx.hubTurn.createMany({ data: { ...key, conversationId, prompt, reply, claimToken, dreamerEligible: false, createdAt: createdAt === undefined ? undefined : new Date(createdAt) }, skipDuplicates: true })
    if (claimToken && inserted.count) return null
    const saved = await tx.hubTurn.findUniqueOrThrow({ where: { organizationId_userId_id: key }, select: { ...fields, claimToken: true } })
    if (saved.conversationId !== conversationId || saved.prompt !== prompt) throw new HTTPException(409, { message: 'This turn ID is already in use.' })
    if (saved.claimToken) {
      const cutoff = new Date(Date.now() - generationTimeoutMs - 30_000)
      if (claimToken && saved.createdAt < cutoff) {
        const acquired = await tx.hubTurn.updateMany({ where: { ...key, claimToken: saved.claimToken, createdAt: { lt: cutoff } }, data: { claimToken, createdAt: new Date() } })
        if (acquired.count) return null
      }
      throw new HTTPException(409, { message: 'This message is already being answered. Retry shortly.' })
    }
    return saved
  })
}

export async function presentHubTurn(db: Database, owner: Owner, turn: Turn) {
  return present(turn, await accessibleHubDocuments(db, owner, turn.documentIds))
}

export const hubHistory = new Hono<AppEnv>()
hubHistory.get('/', async (c) => {
  const owner = hubOwner(c)
  const after = c.req.query('after')
  const [time, id] = after?.split(',') ?? []
  if (after && (!z.uuid().safeParse(id).success || !/^\d{1,15}$/.test(time))) throw new HTTPException(400, { message: 'Invalid history cursor.' })
  const before = after ? new Date(Number(time)) : null
  const rows = await c.get('db').$queryRaw<{ id: string; agentId: string; title: string; preview: string; lastId: string; updatedAt: Date; documentIds: string[] }[]>`
    SELECT c.id, c."agentId", left(first.prompt, 160) AS title, left(last.reply, 160) AS preview,
           last.id AS "lastId", last."createdAt" AS "updatedAt", last."documentIds"
    FROM "hubConversation" c
    CROSS JOIN LATERAL (
      SELECT t.prompt FROM "hubTurn" t WHERE (t."organizationId", t."userId", t."conversationId") = (c."organizationId", c."userId", c.id)
        AND t."claimToken" IS NULL ORDER BY t."createdAt", t.id LIMIT 1
    ) first
    CROSS JOIN LATERAL (
      SELECT t.id, t.reply, t."createdAt", t."documentIds" FROM "hubTurn" t WHERE (t."organizationId", t."userId", t."conversationId") = (c."organizationId", c."userId", c.id)
        AND t."claimToken" IS NULL ORDER BY t."createdAt" DESC, t.id DESC LIMIT 1
    ) last
    WHERE c."organizationId" = ${owner.organizationId} AND c."userId" = ${owner.userId}
      AND (${before}::timestamp IS NULL OR (last."createdAt", c.id) < (${before}::timestamp, ${id ?? null}::uuid))
    ORDER BY last."createdAt" DESC, c.id DESC LIMIT 51`
  const page = rows.slice(0, 50)
  const readable = await accessibleHubDocuments(c.get('db'), owner, [...new Set(page.flatMap((row) => row.documentIds))])
  const summaries = page.map(({ documentIds, ...row }) => ({
    ...row, preview: documentIds.every((id) => readable.has(id)) ? row.preview : unavailableReply,
  })).map((row) => ({ ...row, updatedAt: row.updatedAt.getTime() }))
  const tail = summaries.at(-1)
  return c.json({ summaries, next: rows.length > 50 && tail ? `${tail.updatedAt},${tail.id}` : null })
})
hubHistory.get('/unread', async (c) => {
  const owner = hubOwner(c)
  const count = await c.get('db').hubTurn.count({ where: { ...owner, unread: true, claimToken: null } })
  return c.json({ count })
})
const readRequest = z.object({ turnIds: z.array(z.uuid()).min(1).max(500) })
hubHistory.post('/:conversationId/read', bodyLimit({ maxSize: 24 * 1024 }), async (c) => {
  const owner = hubOwner(c)
  const conversationId = z.uuid().safeParse(c.req.param('conversationId'))
  const input = readRequest.safeParse(await c.req.json().catch(() => null))
  if (!conversationId.success || !input.success) throw new HTTPException(400, { message: 'Invalid read receipt.' })
  await c.get('db').hubTurn.updateMany({
    where: { ...owner, conversationId: conversationId.data, id: { in: input.data.turnIds }, unread: true, claimToken: null },
    data: { unread: false },
  })
  return c.body(null, 204)
})
hubHistory.get('/:conversationId', async (c) => {
  const owner = hubOwner(c)
  const conversationId = c.req.param('conversationId')
  if (!z.uuid().safeParse(conversationId).success) throw new HTTPException(400, { message: 'Invalid conversation ID.' })
  const turns = await c.get('db').hubTurn.findMany({ where: { ...owner, conversationId, claimToken: null },
    select: fields, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
  const readable = await accessibleHubDocuments(c.get('db'), owner, [...new Set(turns.flatMap((turn) => turn.documentIds))])
  return c.json({ turns: turns.map((turn) => present(turn, readable)) })
})
hubHistory.post('/', bodyLimit({ maxSize: 3 * 1024 * 1024 }), async (c) => {
  const input = importedTurn.safeParse(await c.req.json().catch(() => null))
  if (!input.success) throw new HTTPException(400, { message: 'Invalid saved conversation.' })
  const owner = hubOwner(c)
  if (input.data.userId !== owner.userId) throw new HTTPException(403, { message: 'Sign in with the account that saved this chat.' })
  const db = c.get('db')
  const saved = await reserveTurn(db, owner, input.data, null)
  return c.json({ turn: saved && await presentHubTurn(db, owner, saved) })
})
