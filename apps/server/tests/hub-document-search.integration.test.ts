import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { createDatabase } from '../scripts/db'
import { agentChat } from '../src/agent-chat'
import { indexHubDocuments } from '../src/agent-hub/document-index'
import { hubHistory } from '../src/hub-history'
import type { Database } from '../src/db'
import type { AppEnv } from '../src/index'

test.skipIf(!process.env.TEST_HUB_HISTORY_DATABASE_URL)('private Hub chat cites current documents from joined rooms and hides answers after access is removed', async () => {
  const db = createDatabase(process.env.TEST_HUB_HISTORY_DATABASE_URL!) as unknown as Database
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID(), agentId = crypto.randomUUID()
  const sessionId = crypto.randomUUID(), memberId = crypto.randomUUID(), conversationId = crypto.randomUUID()
  const app = new Hono<AppEnv>()
  app.use('*', async (c, next) => {
    c.set('session', { user: { id: userId }, session: { id: sessionId } } as AppEnv['Variables']['session'])
    c.set('organizationId', organizationId)
    c.set('db', db)
    await next()
  })
  app.route('/agents', agentChat)
  app.route('/history', hubHistory)
  const env = { S3_BUCKET: 'test', S3_REGION: 'us-east-1', S3_ENDPOINT: 'https://storage.example.invalid',
    AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', OPENAI_API_KEY: 'test', LLM_MODEL: 'gpt-test',
    OFFICE_SERVICE_URL: 'https://office.example.invalid', OFFICE_SERVICE_TOKEN: 'test'.repeat(8) } as AppEnv['Bindings']
  const headers = { 'Content-Type': 'application/json', 'X-Hub-User': userId }
  const storage = new Map<string, string>()
  async function save(documentId: string, roomId: string, content: unknown, versionNumber: number) {
    const id = crypto.randomUUID(), objectKey = `${organizationId}/${id}`
    const payload = JSON.stringify(typeof content === 'string' ? { format: 'markdown', text: content } : content), bytes = new TextEncoder().encode(payload)
    const checksum = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')
    storage.set(objectKey, payload)
    await db.documentVersion.create({ data: { id, organizationId, roomId, documentId, versionNumber, objectKey,
      authorUserId: userId, mimeType: 'application/json', sizeBytes: bytes.length, checksum } })
    await db.document.update({ where: { id: documentId }, data: { currentVersionId: id } })
    return id
  }
  const rooms = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const documents = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
  const originalFetch = globalThis.fetch
  let toolCalls = 0
  let phase: 'search' | 'direct' | 'office' | 'follow-up' = 'search'
  let inputAfterRevocation = ''
  let passages: { title: string; text: string; citation: string; documentId: string }[] = []
  globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
    const input = args[0]
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === 'storage.example.invalid') return new Response(storage.get(decodeURIComponent(url.pathname.slice('/test/'.length))) ?? null)
    if (url.hostname === 'office.example.invalid') {
      expect(JSON.parse(String(args[1]?.body))).toMatchObject({ operation: 'readRange', sheetId: 'dates', row: 0, column: 0, rows: 1, columns: 1 })
      return Response.json({ cells: [[{ v: 'Second rollout ends Tuesday.' }]] })
    }
    if (url.hostname !== 'api.openai.com') return originalFetch(...args)
    const body = JSON.parse(String(args[1]?.body)) as { input: { type: string; output?: string }[] }
    const toolResult = body.input.find((item) => item.type === 'function_call_output')
    const functionName = phase === 'direct' ? 'readSavedDocument' : phase === 'office' ? 'readSavedOfficeDocument' : 'searchSavedDocuments'
    let output: object[]
    if (toolResult?.output) {
      const read = JSON.parse(toolResult.output)
      passages = phase === 'office' ? [read] : read.passages
      output = [{ type: 'message', id: 'msg_test', role: 'assistant',
        content: [{ type: 'output_text', text: passages.map((p) => `${p.text} ${p.citation}`).join('\n'), annotations: [] }] }]
    } else if (phase === 'follow-up') {
      inputAfterRevocation = JSON.stringify(body.input)
      output = [{ type: 'message', id: 'msg_follow_up', role: 'assistant',
        content: [{ type: 'output_text', text: 'I can check sources again.', annotations: [] }] }]
    } else {
      toolCalls++
      output = [{ type: 'function_call', id: 'fc_test', call_id: 'call_test', name: functionName, status: 'completed',
        arguments: JSON.stringify(phase === 'direct' ? { documentId: documents[0] } : phase === 'office'
          ? { documentId: documents[1], read: { operation: 'readRange', sheetId: 'dates', row: 0, column: 0, rows: 1, columns: 1 } }
          : { query: 'rollout' }) }]
    }
    return Response.json({ id: 'resp_test', model: 'gpt-test', created_at: 1, status: 'completed',
      usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 }, output })
  }, { preconnect: originalFetch.preconnect })
  function send(id: string, prompt: string, clientHistory: { role: string; content: string }[] = []) {
    return app.request(`/agents/${agentId}/chat`, { method: 'POST', headers, body: JSON.stringify({
      messages: [...clientHistory, { role: 'user', content: prompt }], history: { id, conversationId },
    }) }, env)
  }
  try {
    await db.user.create({ data: { id: userId, name: 'Hub test', email: userId + '@example.invalid' } })
    await db.organization.create({ data: { id: organizationId, name: 'Hub test', slug: organizationId } })
    await db.member.create({ data: { id: memberId, organizationId, userId } })
    await db.session.create({ data: { id: sessionId, token: sessionId, userId, expiresAt: new Date(Date.now() + 60_000) } })
    await db.agent.create({ data: { id: agentId, organizationId, createdByUserId: userId, name: 'Scout', nameKey: 'scout', role: 'Research' } })
    await db.room.createMany({ data: rooms.map((id, i) => ({ id, organizationId, createdByUserId: userId, name: `Room ${i + 1}` })) })
    await db.roomMember.createMany({ data: rooms.slice(0, 2).map((roomId) => ({ organizationId, roomId, organizationMemberId: memberId })) })
    await db.document.createMany({ data: documents.map((id, i) => ({ id, organizationId, roomId: rooms[i], title: `Plan ${i + 1}`, kind: i === 1 ? 'SPREADSHEET' : 'DOCUMENT' })) })
    await save(documents[0], rooms[0], 'Previous rollout plan.', 1)
    const versionB = await save(documents[1], rooms[1], { format: 'univer', kind: 'SPREADSHEET',
      snapshot: { sheetOrder: ['dates'], sheets: { dates: { name: 'Dates', cellData: { 0: { 0: { v: 'Second rollout ends Tuesday.' } } } } } } }, 1)
    await save(documents[2], rooms[2], 'Restricted rollout details.', 1)
    await indexHubDocuments(db, env)
    const versionA = await save(documents[0], rooms[0], 'First rollout begins Friday.', 2)

    phase = 'direct'
    const direct = await send(crypto.randomUUID(), 'What does Plan 1 say?')
    expect(direct.status).toBe(200)
    expect(await direct.json()).toMatchObject({ turn: { citations: [{ documentVersionId: versionA }] } })
    expect(passages.map((p) => p.text)).toEqual(['First rollout begins Friday.'])

    phase = 'office'
    const office = await send(crypto.randomUUID(), 'What is in A1 of the dates sheet?')
    expect(office.status).toBe(200)
    expect(await office.json()).toMatchObject({ turn: { citations: [{ documentVersionId: versionB, locator: 'Room 2 · Sheet dates, row 1, column 1, 1 × 1' }] } })

    phase = 'search'
    const beforeIndex = await send(crypto.randomUUID(), 'What does the index say about rollout?')
    expect(beforeIndex.status).toBe(200)
    expect(passages.map((p) => p.documentId)).toEqual([documents[1]])
    await indexHubDocuments(db, env)
    const id = crypto.randomUUID(), question = 'What are the rollout dates?'
    const answer = await send(id, question)
    expect(answer.status).toBe(200)
    const result = await answer.json() as { turn: { citations: { documentVersionId: string }[] } }
    expect(result.turn.citations.map((citation) => citation.documentVersionId).sort()).toEqual([versionA, versionB].sort())
    expect(passages.map((p) => p.documentId).sort()).toEqual(documents.slice(0, 2).sort())
    expect(await db.roomAgent.count({ where: { organizationId } })).toBe(0)
    expect(await db.knowledgeSource.count({ where: { organizationId } })).toBe(0)

    await db.roomMember.delete({ where: { roomId_organizationMemberId: { roomId: rooms[1], organizationMemberId: memberId } } })
    const unavailable = { reply: 'This answer used saved documents that are no longer available to you.', citations: [] }
    const found = await app.request(`/history/${conversationId}`, { headers }, env)
    expect(await found.json()).toMatchObject({ turns: expect.arrayContaining([expect.objectContaining({ id, ...unavailable })]) })
    const previews = await app.request('/history', { headers }, env)
    expect(await previews.json()).toMatchObject({ summaries: [{ preview: unavailable.reply }] })
    expect(await (await send(id, question)).json()).toMatchObject({ turn: unavailable })
    expect(toolCalls).toBe(4)
    phase = 'follow-up'
    const followUp = await send(crypto.randomUUID(), 'Can you recap?', [{ role: 'assistant', content: 'Second rollout ends Tuesday.' }])
    expect(followUp.status).toBe(200)
    expect(inputAfterRevocation).not.toContain('Second rollout ends Tuesday')
    expect(inputAfterRevocation).toContain('First rollout begins Friday')
  } finally {
    globalThis.fetch = originalFetch
    await db.organization.deleteMany({ where: { id: organizationId } })
    await db.user.deleteMany({ where: { id: userId } })
    await db.$disconnect()
  }
}, 25_000)
