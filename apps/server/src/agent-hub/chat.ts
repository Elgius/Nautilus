import { queueDreamerTurn } from '../knowledge/dreamer/events'
import { captureMemoryContext, type MemoryCapture } from '../knowledge/memory-context'
import { dispatchMemoryTurn, memoryEnabled, recallMemories, withRecalledMemories } from '../knowledge/memory'
import { buildHubCitations } from '../../../../shared/agent-citations'
import type { HubSource } from '../../../../shared/room-chat'
import { createDatabase, type Database } from '../db'
import { createKnowledgeSkill } from './knowledge'
import { createDiscoverySkill } from './discovery'
import { createHubDocumentSkill } from './documents'
import { Hono } from 'hono'
import { createUIMessageStreamResponse, toUIMessageStream } from 'ai'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { stream } from 'hono/streaming'
import { createAgentModel, createLLMAgent, parseAgentChat } from '../ai'
import type { AppEnv } from '../index'
import { generationTimeoutMs, hubIds, hubOwner, presentHubTurn, reserveTurn, savedHubContext } from '../hub-history'
import { personalAgentScope } from '../personal-agents'

const generationError = 'The agent could not complete this response. Please try again.'

// Mounted behind the existing session, live membership, and origin checks.
export const agentChat = new Hono<AppEnv>()
agentChat.post('/:agentId/chat', bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
  const body = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: 'Enter a valid agent chat request.' })
  })
  const input = parseAgentChat(body)
  const history = body.history === undefined ? undefined : hubIds.safeParse(body.history)
  if (history && !history.success) throw new HTTPException(400, { message: 'Invalid saved chat request.' })
  const ids = history?.data
  const owner = ids ? hubOwner(c) : undefined
  const profile = await c.get('db').agent.findFirst({
    where: { id: c.req.param('agentId'), ...personalAgentScope(c.get('organizationId'), c.get('session').user.id) },
    select: { id: true, name: true, role: true, rules: true },
  })
  if (!profile) throw new HTTPException(404, { message: 'Agent not found.' })
  const agentId = profile.id
  const prompt = input.messages[input.messages.length - 1].content
  const model = createAgentModel(c.env)
  const identity = { organizationId: c.get('organizationId'), userId: c.get('session').user.id }
  const sessionId = c.get('session').session?.id
  const authorize = async (db: Database) => {
    if (!sessionId || !await db.session.findFirst({ where: { id: sessionId, userId: identity.userId, expiresAt: { gt: new Date() } }, select: { id: true } }) ||
      !await db.member.findUnique({ where: { organizationId_userId: identity }, select: { id: true } })) throw new Error('Agent access expired.')
  }
  // Streamed tools and history writes can outlive the request DB connection.
  const withConnection = async <T>(action: (db: Database) => Promise<T>) => {
    const db = createDatabase(c.env.DATABASE_URL)
    try { return await action(db) } finally { await db.$disconnect() }
  }
  const withDatabase = async <T>(action: (db: Database) => Promise<T>) => {
    const authorizedAction = async (db: Database) => { await authorize(db); return action(db) }
    return owner && !input.stream ? authorizedAction(c.get('db')) : withConnection(authorizedAction)
  }
  const sources = new Map<string, HubSource>()
  const documentIds = new Set<string>()
  const recordSources = async (incoming: HubSource[]) => { for (const source of incoming) sources.set(source.id, source) }
  const memory: MemoryCapture | undefined = await memoryEnabled(c.get('db'), identity).catch(() => false)
    ? { requested: false, messages: [] } : undefined
  const turnId = history?.success ? history.data.id : crypto.randomUUID()
  const claimToken = crypto.randomUUID()
  const submitMemory = async (reply: string, completedAt: Date, hubTurnId?: string) => {
    if (!memory?.requested || !reply.trim()) return
    const turn = { ...identity, turnId, hubTurnId, hubClaimToken: hubTurnId ? claimToken : undefined, completedAt: completedAt.toISOString(), prompt, reply,
      context: captureMemoryContext(memory.messages), sources: [...sources.values()], documentIds: [...documentIds] }
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await dispatchMemoryTurn(c.env, turn); return }
      catch { if (attempt === 2) console.error('Agent Hub memory handoff failed.') }
    }
  }
  const agent = createLLMAgent(profile, model, owner ? [createHubDocumentSkill(withDatabase, c.env, owner, documentIds, sources)] : [
    createDiscoverySkill(withDatabase, identity.organizationId, identity.userId),
    createKnowledgeSkill(withDatabase, identity, ['ORGANIZATION'], c.req.raw.signal, recordSources),
  ], { memory })
  const turnFilter = { ...owner, id: ids?.id, claimToken }
  const releaseTurn = (db: Database) => db.hubTurn.deleteMany({ where: turnFilter })
  const saveTurn = async (db: Database, scope: NonNullable<typeof owner>, turnIds: NonNullable<typeof ids>,
    result: { text: string; citations: ReturnType<typeof buildHubCitations>; finishReason: string }) => {
    if (!result.text.trim()) throw new HTTPException(502, { message: 'The agent returned an empty reply.' })
    const createdAt = new Date()
    const turn = await presentHubTurn(db, scope, { ...turnIds, documentIds: [...documentIds], citations: result.citations,
      conversation: { agentId }, prompt, reply: result.text, createdAt, unread: true })
    // Arm the durable handoff while the reservation still exists. The worker
    // checks the finalized reply before doing any extraction.
    if (result.finishReason === 'stop') await submitMemory(result.text, createdAt, turnIds.id)
    const saved = await db.hubTurn.updateMany({
      where: turnFilter,
      data: { dreamerEligible: result.finishReason === 'stop', reply: result.text, documentIds: [...documentIds], citations: result.citations, claimToken: null, createdAt, unread: true },
    })
    if (!saved.count) throw new HTTPException(409, { message: 'The request expired. Retry the message.' })
    if (c.env.DREAMER && result.finishReason === 'stop') {
      c.executionCtx.waitUntil(queueDreamerTurn(c.env, { ...identity, roomId: null, turnId }).catch(() => {
        console.error('Dreamer wake failed. Hub turn remains queued.')
      }))
    }
    return turn
  }
  const generationOptions = async (abortSignal: AbortSignal) => {
    const messages = owner && ids
      ? await withDatabase((db) => savedHubContext(db, owner, ids.conversationId, prompt, documentIds))
      : input.messages
    const memories = memory ? await withDatabase((db) => recallMemories(db, identity, prompt)).catch(() => []) : []
    return { messages: withRecalledMemories(messages, memories), abortSignal }
  }
  if (owner && ids) {
    const turn = await reserveTurn(c.get('db'), owner, { ...ids, agentId: profile.id, prompt, reply: '' }, claimToken)
    const visible = turn && await presentHubTurn(c.get('db'), owner, turn)
    if (input.stream) {
      c.header('Content-Type', 'application/x-ndjson')
      c.header('Cache-Control', 'no-store, no-transform')
      c.header('X-Accel-Buffering', 'no')
      if (visible) return c.body(JSON.stringify({ turn: visible }) + '\n')
      return stream(c, async (output) => {
        const disconnect = new AbortController()
        output.onAbort(() => disconnect.abort())
        const signal = AbortSignal.any([c.req.raw.signal, disconnect.signal, AbortSignal.timeout(generationTimeoutMs)])
        try {
          const result = await agent.stream(await generationOptions(signal))
          let finishReason: string | undefined
          let streamedStepText = false
          for await (const part of result.stream) {
            if (part.type === 'error' || part.type === 'abort') throw new Error(generationError)
            if (part.type === 'finish') finishReason = part.finishReason
            // The saved reply contains only the final model step's text.
            if (part.type === 'start-step' && streamedStepText) {
              await output.writeln(JSON.stringify({ reset: true }))
              streamedStepText = false
            }
            // Keep document-backed text private until the final access check.
            if (part.type === 'text-delta' && part.text && !documentIds.size) {
              await output.writeln(JSON.stringify({ delta: part.text }))
              streamedStepText = true
            }
          }
          signal.throwIfAborted()
          if (!finishReason || finishReason === 'error') throw new Error(generationError)
          const text = await result.text
          const citations = buildHubCitations(text, [...sources.values()])
          const completed = await withDatabase((db) => saveTurn(db, owner, ids, { text, citations, finishReason }))
          await output.writeln(JSON.stringify({ turn: completed }))
        } catch (error) {
          await withConnection(releaseTurn).catch(() => console.error('Could not release the saved chat turn.'))
          if (!output.aborted) await output.writeln(JSON.stringify({ error: error instanceof HTTPException ? error.message : generationError }))
        }
      })
    }
    if (visible) return c.json({ agentId: profile.id, text: visible.reply, citations: visible.citations, turn: visible })
  }
  const generate = async () => {
    const abortSignal = owner ? AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(generationTimeoutMs)]) : c.req.raw.signal
    const options = await generationOptions(abortSignal)
    if (input.stream) {
      const result = await agent.stream(options)
      let responseText = ''
      let failed = false
      const memoryToolCalls = new Set<string>()
      return createUIMessageStreamResponse({
        stream: toUIMessageStream({
          stream: result.stream,
          // Provider errors may include credentials, prompts, or internal URLs.
          onError: () => 'The agent could not complete this response. Please try again.',
        }).pipeThrough(new TransformStream({ transform(chunk, controller) {
          if ('toolName' in chunk && chunk.toolName === 'rememberTurn' && 'toolCallId' in chunk) memoryToolCalls.add(chunk.toolCallId)
          if ('toolCallId' in chunk && memoryToolCalls.has(chunk.toolCallId)) return
          if (chunk.type === 'text-delta') responseText += chunk.delta
          if (chunk.type === 'error' || chunk.type === 'abort') failed = true
          if (chunk.type === 'finish') {
            controller.enqueue({ type: 'data-citations', data: { citations: buildHubCitations(responseText, [...sources.values()]) } })
            if (memory?.requested && !failed && !c.req.raw.signal.aborted && (!chunk.finishReason || chunk.finishReason === 'stop')) c.executionCtx.waitUntil(submitMemory(responseText, new Date()))
          }
          controller.enqueue(chunk)
        } })),
      })
    }
    const result = await agent.generate(options)
    return { text: result.text, citations: buildHubCitations(result.text, [...sources.values()]), finishReason: result.finishReason, usage: result.totalUsage }
  }
  try {
    const result = await generate().catch(() => {
      throw new HTTPException(502, { message: generationError })
    })
    if (result instanceof Response) return result
    if (owner && ids) {
      const turn = await saveTurn(c.get('db'), owner, ids, result)
      return c.json({ ...result, text: turn.reply, citations: turn.citations, agentId: profile.id, turn })
    }
    if (result.finishReason === 'stop' && memory?.requested) c.executionCtx.waitUntil(submitMemory(result.text, new Date()))
    return c.json({ agentId: profile.id, ...result })
  } catch (error) {
    if (owner && ids) await releaseTurn(c.get('db'))
    throw error
  }
})
