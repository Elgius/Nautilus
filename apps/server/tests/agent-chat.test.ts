import { expect, test, spyOn } from 'bun:test'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { agentChat } from '../src/agent-chat'
import type { AppEnv } from '../src/index'
import * as database from '../src/db'
import type { Database } from '../src/db'

// The parent application provides authentication and membership middleware.
// Exercise this router's tenant predicate without a real database or LLM key.
function harness(found: boolean, historyDatabase?: object) {
  const lookups: unknown[] = []
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('organizationId', 'org-1')
    c.set('session', { user: { id: 'user-1' }, session: { id: 'session' } } as AppEnv['Variables']['session'])
    c.set('db', { ...historyDatabase, agent: { findFirst: async (query: unknown) => {
      lookups.push(query)
      return found ? { id: 'agent-1', name: 'Scout', role: 'Research', rules: [] } : null
    } } } as unknown as Database)
    await next()
  })
  app.route('/agents', agentChat)
  app.onError((error, c) => c.json({ error: error.message }, error instanceof HTTPException ? error.status : 500))
  return { app, lookups }
}

test('chat lookup scopes the agent to the current organization before resolving AI configuration', async () => {
  const { app, lookups } = harness(false)
  const response = await app.request('/agents/agent-1/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
  }, {})
  expect(response.status).toBe(404)
  expect(lookups[0]).toMatchObject({ where: { id: 'agent-1', organizationId: 'org-1', createdByUserId: 'user-1' } })
})

test('chat reports unavailable AI without breaking unrelated endpoints', async () => {
  const { app } = harness(true)
  const response = await app.request('/agents/agent-1/chat', {
    method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
  }, {})
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ error: 'Agent AI is not configured.' })
})

test('chat rejects malformed or oversized input before looking up an agent', async () => {
  const { app, lookups } = harness(true)
  for (const [body, status] of [['{', 400], ['x'.repeat(256 * 1024 + 1), 413]] as const) {
    const response = await app.request('/agents/agent-1/chat', { method: 'POST', body }, {})
    expect(response.status).toBe(status)
  }
  expect(lookups).toHaveLength(0)
})


test('roomless JSON responses include an explicit citations array and reject invented provenance', async () => {
  const { app } = harness(true)
  const mockedFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async () => Response.json({ id: 'resp_test', model: 'gpt-test', created_at: 1, status: 'completed', usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
    output: [{ type: 'message', id: 'msg_test', role: 'assistant', content: [{ type: 'output_text', text: 'Hello [Made up](#source-invented)', annotations: [] }] }],
  }), { preconnect: globalThis.fetch.preconnect }))
  try {
    const response = await app.request('/agents/agent-1/chat', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }) }, { OPENAI_API_KEY: 'test', LLM_MODEL: 'gpt-test' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ text: 'Hello [Made up](#source-invented)', citations: [] })
  } finally { mockedFetch.mockRestore() }
})

const providerEvents = [
  { type: 'response.created', response: { id: 'resp_test', model: 'gpt-test', created_at: 1 } },
  { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg_test', role: 'assistant', content: [] } },
  { type: 'response.content_part.added', item_id: 'msg_test', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
  { type: 'response.output_text.delta', item_id: 'msg_test', output_index: 0, content_index: 0, delta: 'Hello' },
  { type: 'response.completed', response: { id: 'resp_test', model: 'gpt-test', created_at: 1, status: 'completed', usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 }, output: [] } },
]
const providerEvent = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`

test('roomless streaming responses include citation JSON before the finish event', async () => {
  const { app } = harness(true)
  const mockedFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async () => new Response(providerEvents.map(providerEvent).join(''), { headers: { 'Content-Type': 'text/event-stream' } }), { preconnect: globalThis.fetch.preconnect }))
  try {
    const response = await app.request('/agents/agent-1/chat', { method: 'POST', body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'Hello' }] }) }, { OPENAI_API_KEY: 'test', LLM_MODEL: 'gpt-test' })
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('"type":"data-citations","data":{"citations":[]}')
    expect(body.indexOf('"type":"data-citations"')).toBeLessThan(body.lastIndexOf('"type":"finish"'))
  } finally { mockedFetch.mockRestore() }
})

test('saved chat streams by model step, replays the saved reply, and protects document-backed text', async () => {
  const history = { id: crypto.randomUUID(), conversationId: crypto.randomUUID() }
  let saved: ({ claimToken: string | null; reply: string; prompt: string; createdAt: Date }) | undefined
  let priorDocument = false
  let documentReadable = true
  let memoryEnabled = false
  let streamMemoryStep = false
  const hubTurn = {
    createMany: async ({ data }: { data: { claimToken: string; reply: string; prompt: string } }) => {
      if (saved) return { count: 0 }
      saved = { ...data, createdAt: new Date() }
      return { count: 1 }
    },
    findMany: async () => priorDocument ? [{ prompt: 'Find the plan', reply: 'Private plan', documentIds: ['doc'] }] : [],
    findUniqueOrThrow: async () => ({ ...saved, documentIds: [], conversationId: history.conversationId, conversation: { agentId: 'agent-1' } }),
    updateMany: async ({ data, where }: { data: { claimToken: null; reply: string; createdAt: Date }; where: { claimToken: string } }) => {
      if (saved?.claimToken !== where.claimToken) return { count: 0 }
      saved = { ...saved, ...data }
      return { count: 1 }
    },
    deleteMany: async ({ where }: { where: { claimToken: string } }) => {
      if (saved?.claimToken === where.claimToken) saved = undefined
    },
  }
  const { app } = harness(true, {
    agentMemorySettings: { findUnique: async () => ({ enabled: memoryEnabled }) },
    $transaction: async (run: (tx: unknown) => unknown) => run({
      hubTurn, hubConversation: { createMany: async () => {}, findUniqueOrThrow: async () => ({ agentId: 'agent-1' }) },
    }),
  })
  const connection = spyOn(database, 'createDatabase').mockReturnValue({ hubTurn, session: { findFirst: async () => ({ id: 'session' }) },
    document: { findMany: async () => documentReadable ? [{ id: 'doc' }] : [] },
    member: { findUnique: async () => ({ id: 'member' }) }, $disconnect: async () => {} } as unknown as Database)
  let providerStarted: (() => void) | undefined
  let finishProvider!: (ok: boolean) => void
  const encoding = new TextEncoder()
  const mockedFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(async () => new Response(new ReadableStream({
    start(controller) {
      const memoryStep = streamMemoryStep
      streamMemoryStep = false
      const write = (event: unknown) => controller.enqueue(encoding.encode(providerEvent(event)))
      for (const event of providerEvents.slice(0, -1)) {
        write(memoryStep && event.type === 'response.output_text.delta' ? { ...event, delta: 'Let me remember that.' } : event)
      }
      finishProvider = (ok) => {
        if (!ok) { controller.error(new Error('Private provider error')); return }
        if (memoryStep) write({ type: 'response.output_item.done', output_index: 1,
          item: { type: 'function_call', id: 'fc_memory', call_id: 'call_memory', name: 'rememberTurn', arguments: '{}', status: 'completed' } })
        write(providerEvents.at(-1))
        controller.close()
      }
      providerStarted?.()
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } }), { preconnect: globalThis.fetch.preconnect }))
  const send = () => app.request('/agents/agent-1/chat', {
    method: 'POST', headers: { 'X-Hub-User': 'user-1' },
    body: JSON.stringify({ stream: true, history, messages: [{ role: 'user', content: 'Hello' }] }),
  }, { OPENAI_API_KEY: 'test', LLM_MODEL: 'gpt-test', KNOWLEDGE_WORKER: {
    idFromName: () => 'memory', get: () => ({ fetch: async () => new Response(null, { status: 204 }) }),
  } })

  try {
    const response = await send()
    expect(response.headers.get('Content-Type')).toBe('application/x-ndjson')
    const failed = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    expect((await failed.read()).value).toBe('{"delta":"Hello"}\n')
    finishProvider(false)
    expect(JSON.parse((await failed.read()).value!)).toEqual({ error: 'The agent could not complete this response. Please try again.' })
    expect(saved).toBeUndefined()
    const reader = (await send()).body!.pipeThrough(new TextDecoderStream()).getReader()
    expect((await reader.read()).value).toBe('{"delta":"Hello"}\n')
    expect(saved?.reply).toBe('')
    expect((await send()).status).toBe(409)
    finishProvider(true)
    const terminal = JSON.parse((await reader.read()).value!)
    expect(terminal).toMatchObject({ turn: { ...history, reply: 'Hello' } })
    expect(saved).toMatchObject({ claimToken: null, reply: 'Hello' })
    expect((await reader.read()).done).toBe(true)
    expect(await (await send()).json()).toMatchObject(terminal)
    expect(mockedFetch).toHaveBeenCalledTimes(2)

    history.id = crypto.randomUUID()
    saved = undefined
    memoryEnabled = true
    streamMemoryStep = true
    const multiStepReader = (await send()).body!.pipeThrough(new TextDecoderStream()).getReader()
    expect((await multiStepReader.read()).value).toBe('{"delta":"Let me remember that."}\n')
    finishProvider(true)
    expect((await multiStepReader.read()).value).toBe('{"reset":true}\n')
    expect((await multiStepReader.read()).value).toBe('{"delta":"Hello"}\n')
    finishProvider(true)
    const multiStepTurn = JSON.parse((await multiStepReader.read()).value!)
    expect(multiStepTurn).toMatchObject({ turn: { ...history, reply: 'Hello' } })
    expect(saved).toMatchObject({ claimToken: null, reply: 'Hello' })
    expect((await multiStepReader.read()).done).toBe(true)
    expect(await (await send()).json()).toMatchObject(multiStepTurn)

    history.id = crypto.randomUUID()
    saved = undefined
    priorDocument = true
    const started = new Promise<void>((resolve) => { providerStarted = resolve })
    const protectedReader = (await send()).body!.pipeThrough(new TextDecoderStream()).getReader()
    await started
    documentReadable = false
    finishProvider(true)
    const protectedTurn = JSON.parse((await protectedReader.read()).value!)
    expect(protectedTurn).toMatchObject({ turn: { reply: 'This answer used saved documents that are no longer available to you.', citations: [] } })
    expect((await protectedReader.read()).done).toBe(true)
  } finally { mockedFetch.mockRestore(); connection.mockRestore() }
})
