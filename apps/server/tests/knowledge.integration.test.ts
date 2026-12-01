import { DREAMER_OFFLINE_MS, recordPresence, reviewAt } from '../src/knowledge/dreamer/presence'
import { dreamerHistory, processDreamerTurn, undoDreamerCorrection } from '../src/knowledge/dreamer/review'
import { MockLanguageModelV4 } from 'ai/test'
import { editMemory, listMemories, processMemoryTurn, recallMemories, setMemoryEnabled } from '../src/knowledge/memory'
import { queueTaggedSource } from '../src/knowledge/dispatch'
import { expect, test } from 'bun:test'
import { PrismaNeon } from '@prisma/adapter-neon'
import { neonConfig } from '@neondatabase/serverless'
import { PrismaClient } from '../src/generated/prisma-tooling/client'
import type { Database } from '../src/db'
import type { Bindings } from '../src/env'
import { knowledgeService } from '../src/knowledge/service'
import { processKnowledgeStep } from '../src/knowledge/runner'
import type { Chunk, Finding } from '../src/knowledge/content'

// Dedicated test DB only. Optional proxy supports a local, isolated Postgres test instance.
const connection = process.env.KNOWLEDGE_TEST_DATABASE_URL
const proxy = process.env.KNOWLEDGE_TEST_WS_PROXY
if (proxy) {
  if (!proxy.startsWith('127.0.0.1:')) throw new Error('Test websocket proxies must be local.')
  neonConfig.wsProxy = () => proxy
  neonConfig.useSecureWebSocket = false
  neonConfig.forceDisablePgSSL = true
  neonConfig.pipelineConnect = false
  neonConfig.poolQueryViaFetch = false
  neonConfig.webSocketConstructor = WebSocket
}
const env = {} as Bindings
const finding = (chunk: Chunk): Finding[] => [{ category: 'Progress', title: 'Evidence', body: chunk.text.slice(0, 200), evidence: chunk.text.slice(0, 100), locator: chunk.locator }]

test.skipIf(!connection)('knowledge database: tenant isolation, citations, event dispatch, chunk recovery and revocation', async () => {
  const client = new PrismaClient({ adapter: new PrismaNeon({ connectionString: connection!, options: '-c timezone=UTC' }) })
  const db = client as unknown as Database
  const org = crypto.randomUUID(), otherOrg = crypto.randomUUID(), owner = crypto.randomUUID(), teammate = crypto.randomUUID()
  let room = '', documentId = '', taggedMessageId = ''
  try {
    await client.user.createMany({ data: [owner, teammate].map((id) => ({ id, name: 'Knowledge test', email: `${id}@example.com` })) })
    await client.organization.createMany({ data: [org, otherOrg].map((id) => ({ id, name: 'Knowledge test', slug: id })) })
    await client.member.createMany({ data: [{ id: owner, organizationId: org, userId: owner, role: 'owner' }, { id: teammate, organizationId: org, userId: teammate, role: 'member' }] })
    const created = await client.room.create({ data: { organizationId: org, name: 'Test room', createdByUserId: owner, members: { create: [{ organizationMemberId: owner, role: 'OWNER' }, { organizationMemberId: teammate, role: 'MEMBER' }] } } })
    room = created.id
    const doc = await client.document.create({ data: { organizationId: org, roomId: room, kind: 'DOCUMENT', title: 'Release' } })
    documentId = doc.id
    const version = await client.documentVersion.create({ data: { organizationId: org, roomId: room, documentId, versionNumber: 1, authorUserId: owner, objectKey: crypto.randomUUID(), mimeType: 'application/json', sizeBytes: 1, checksum: 'test' } })
    await client.document.update({ where: { id: documentId }, data: { currentVersionId: version.id } })
    const message = await client.roomMessage.create({ data: { organizationId: org, roomId: room, authorUserId: owner, text: 'Tagged decision: release approved.' } })
    taggedMessageId = message.id
    await client.roomMessage.create({ data: { organizationId: org, roomId: room, authorUserId: owner, text: 'UNTAGGED PRIVATE CHAT MUST NOT BE READ' } })
    const own = knowledgeService(db, { organizationId: org, userId: owner }), peer = knowledgeService(db, { organizationId: org, userId: teammate })
    const ownBase = await own.base('PERSONAL'), peerBase = await peer.base('PERSONAL')
    expect(ownBase.id).not.toBe(peerBase.id)
    await expect(Promise.resolve(client.knowledgeBase.create({ data: { organizationId: org, scope: 'PERSONAL' } }))).rejects.toThrow()
    await expect(Promise.resolve(client.knowledgeBase.create({ data: { organizationId: org, scope: 'PERSONAL', ownerUserId: owner } }))).rejects.toThrow()
    expect(await own.base('PERSONAL')).toMatchObject({ id: ownBase.id })
    await expect(knowledgeService(db, { organizationId: otherOrg, userId: owner }).base('PERSONAL')).rejects.toThrow('Organisation not found')
    await expect(peer.tag({ scope: 'ORGANIZATION', roomId: room, documentId })).rejects.toThrow('approve sharing')
    const { source: personal } = await own.tag({ scope: 'PERSONAL', roomId: room, documentId })
    expect((await own.tag({ scope: 'PERSONAL', roomId: room, documentId })).source.id).toBe(personal.id)
    const { source: shared } = await own.tag({ scope: 'ORGANIZATION', roomId: room, messageId: taggedMessageId })
    expect((await peer.list('PERSONAL')).sources).toHaveLength(0)
    expect((await peer.list('ORGANIZATION')).sources).toHaveLength(1)
    await expect(peer.remove('ORGANIZATION', shared.id)).rejects.toThrow('cannot remove')
    await expect(peer.configure('ORGANIZATION', false)).rejects.toThrow('admin')

    const queue = (sourceId: string) => db.$transaction((tx) => queueTaggedSource(tx, sourceId))
    const [personalRunId, sharedRunId] = await Promise.all([queue(personal.id), queue(shared.id)])
    expect(personalRunId).toBeTruthy()
    expect(sharedRunId).toBeTruthy()
    expect(await queue(personal.id)).toBe(personalRunId)
    expect(await client.knowledgeRun.count({ where: { sourceId: personal.id } })).toBe(1)
    let readCount = 0, generated: string[] = []
    const deps = { readDocument: async () => { readCount++; return { currentVersionId: version.id, content: { format: 'markdown', text: 'Approved work. '.repeat(1500) } } }, generate: async (chunk: Chunk) => { generated.push(chunk.text); return finding(chunk) } }
    const nextAt = await processKnowledgeStep(db, env, personalRunId!, deps)
    expect(nextAt).toBeInstanceOf(Date)
    expect(await client.knowledgeEntry.count({ where: { sourceId: personal.id } })).toBe(0)
    const checkpoint = await client.knowledgeRun.findUniqueOrThrow({ where: { id: personalRunId! } })
    expect(checkpoint.nextChunk).toBe(1)
    await client.knowledgeRun.update({ where: { id: personalRunId! }, data: { status: 'running', leaseToken: 'dead-worker', leaseExpiresAt: new Date(0) } })
    await processKnowledgeStep(db, env, personalRunId!, deps)
    expect(readCount).toBe(2)
    expect(generated.join('')).toBe('Approved work. '.repeat(1500))
    expect((await own.list('PERSONAL')).sources[0].entry).not.toBeNull()
    const history = await own.history('PERSONAL', personal.id)
    expect(history.revisions[0].citations).toHaveLength(2)
    expect(history.revisions[0].citations.every((c) => c.documentVersionId === version.id)).toBe(true)

    generated = []
    await processKnowledgeStep(db, env, sharedRunId!, { generate: async (chunk) => { generated.push(chunk.text); return finding(chunk) } })
    expect(generated).toEqual(['Tagged decision: release approved.'])
    expect((await peer.list('ORGANIZATION')).sources[0].entry?.body).toContain('release approved')
    expect((await own.history('ORGANIZATION', shared.id)).revisions[0].citations[0].quote).toBe('Tagged decision: release approved.')
    expect((await peer.list('PERSONAL')).sources).toHaveLength(0)
    await expect(peer.history('PERSONAL', personal.id)).rejects.toThrow('unavailable')

    // An unchanged source does not queue another model call.
    expect(await queue(personal.id)).toBeNull()

    // Document saves invalidate reports for all writers, and failed runs retry with
    // redacted errors while preserving the previous revision in history.
    const version2 = await client.documentVersion.create({ data: { organizationId: org, roomId: room, documentId, versionNumber: 2, authorUserId: owner, objectKey: crypto.randomUUID(), mimeType: 'application/json', sizeBytes: 1, checksum: 'test' } })
    await client.document.update({ where: { id: documentId }, data: { currentVersionId: version2.id } })
    expect((await own.list('PERSONAL')).sources[0].entry).toBeNull()
    await queue(personal.id)
    const failedRun = await client.knowledgeRun.findFirstOrThrow({ where: { sourceId: personal.id, status: 'pending' } })
    const failureDeps = { readDocument: async () => ({ currentVersionId: version2.id, content: { format: 'markdown', text: 'Updated source.' } }), generate: async (): Promise<Finding[]> => { throw new Error('PRIVATE-PROVIDER-SECRET') } }
    for (let attempt = 0; attempt < 3; attempt++) {
      await client.knowledgeRun.update({ where: { id: failedRun.id }, data: { nextAttemptAt: new Date(0) } })
      await processKnowledgeStep(db, env, failedRun.id, failureDeps)
    }
    const failed = await client.knowledgeRun.findUniqueOrThrow({ where: { id: failedRun.id } })
    expect(failed.status).toBe('failed'); expect(failed.attempts).toBe(3)
    expect(failed.error).not.toContain('PRIVATE-PROVIDER-SECRET')
    expect(failed.findings).toEqual([])
    expect((await own.history('PERSONAL', personal.id)).revisions).toHaveLength(1)
    await own.refresh('PERSONAL'); await queue(personal.id)
    const pausedRun = await client.knowledgeRun.findFirstOrThrow({ where: { sourceId: personal.id, status: 'pending' } })
    await own.configure('PERSONAL', false)
    await processKnowledgeStep(db, env, pausedRun.id, { readDocument: async () => { throw new Error('Paused agent must not read') } })
    expect((await client.knowledgeRun.findUniqueOrThrow({ where: { id: pausedRun.id } })).status).toBe('cancelled')
    await expect(own.refresh('PERSONAL')).rejects.toThrow('Resume')
    await own.configure('PERSONAL', true); await queue(personal.id)
    const resumedRun = await client.knowledgeRun.findFirstOrThrow({ where: { sourceId: personal.id, status: 'pending' } })
    await processKnowledgeStep(db, env, resumedRun.id, { readDocument: failureDeps.readDocument, generate: async (chunk) => finding(chunk) })
    expect((await own.list('PERSONAL')).sources[0].entry?.revision).toBe(2)

    // SQL trigger invalidates findings synchronously for every persisted message writer.
    await client.roomMessage.update({ where: { id: taggedMessageId }, data: { text: 'Changed decision: release delayed.' } })
    expect((await peer.list('ORGANIZATION')).sources[0].entry).toBeNull()
    await queue(shared.id)
    const edited = await client.knowledgeRun.findFirstOrThrow({ where: { sourceId: shared.id, status: 'pending' } })
    await processKnowledgeStep(db, env, edited.id, { generate: async (chunk) => { await own.remove('ORGANIZATION', shared.id); return finding(chunk) } })
    expect((await peer.list('ORGANIZATION')).sources).toHaveLength(0)
    expect(await client.knowledgeEntryRevision.count({ where: { entry: { sourceId: shared.id } } })).toBe(1)
    expect((await client.knowledgeRun.findUniqueOrThrow({ where: { id: edited.id } })).status).toBe('cancelled')
    await expect(own.history('ORGANIZATION', shared.id)).rejects.toThrow('unavailable')

    const identity = { organizationId: org, userId: owner }
    const prompt = 'Please always use ISO dates.'
    const turn = { ...identity, roomId: room, turnId: crypto.randomUUID(), completedAt: new Date().toISOString(),
      prompt, reply: 'I’ll use ISO dates.', context: [{ role: 'user', content: prompt }] }
    const model = new MockLanguageModelV4({ doGenerate: {
      usage: { inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 20, text: 20, reasoning: undefined } }, warnings: [],
      finishReason: { unified: 'stop', raw: undefined },
      content: [{ type: 'text', text: JSON.stringify({ memories: [
        { key: 'date-format', text: 'Use ISO dates.', quote: 'always use ISO dates' },
        { key: 'fabricated', text: 'Made-up preference', quote: 'Never said this' },
      ] }) }],
    } })
    await processMemoryTurn(db, env, turn, () => model)
    const rows = await listMemories(db, identity)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ text: 'Use ISO dates.', quote: 'always use ISO dates', sourceTurnId: turn.turnId })
    expect(await listMemories(db, { ...identity, userId: teammate })).toEqual([])
    await processMemoryTurn(db, env, turn, () => { throw new Error('Duplicate turn called the model') })
    expect(await recallMemories(db, identity, 'Format dates')).toEqual(['Use ISO dates.'])
    expect(await recallMemories(db, { ...identity, organizationId: otherOrg }, 'Format dates')).toEqual([])
    expect(await recallMemories(db, { ...identity, userId: teammate }, 'Format dates')).toEqual([])
    const sourceMembership = { roomId_organizationMemberId: { roomId: room, organizationMemberId: owner } }
    await client.roomMember.delete({ where: sourceMembership })
    expect(await recallMemories(db, identity, 'Format dates')).toEqual([])
    await client.roomMember.create({ data: { organizationId: org, roomId: room, organizationMemberId: owner, role: 'OWNER' } })
    expect(await editMemory(db, identity, rows[0].id, 'Use ISO dates in reports.')).toBe(true)
    expect(await recallMemories(db, identity, 'Format dates')).toEqual(['Use ISO dates in reports.'])
    expect(await editMemory(db, identity, rows[0].id, null)).toBe(true)
    await processMemoryTurn(db, env, { ...turn, turnId: crypto.randomUUID() }, () => model)
    expect(await listMemories(db, identity)).toEqual([])
    await setMemoryEnabled(db, identity, false)
    await processMemoryTurn(db, env, { ...turn, turnId: crypto.randomUUID() }, () => { throw new Error('Paused memory called the model') })

    await setMemoryEnabled(db, identity, true)
    const now = Date.now()
    const mainTab = crypto.randomUUID(), secondTab = crypto.randomUUID()
    await recordPresence(db, owner, { tabId: mainTab, sequence: 1, active: true }, now)
    await recordPresence(db, owner, { tabId: secondTab, sequence: 1, active: true }, now + 10)
    const oneTabLeft = await recordPresence(db, owner, { tabId: mainTab, sequence: 2, active: false }, now + 20)
    expect(reviewAt(oneTabLeft)).toBe(now + 10 + 75_000 + DREAMER_OFFLINE_MS)
    const bothClosed = await recordPresence(db, owner, { tabId: secondTab, sequence: 2, active: false }, now + 30)
    expect(reviewAt(bothClosed)).toBe(now + 30 + DREAMER_OFFLINE_MS)
    const reordered = await recordPresence(db, owner, { tabId: secondTab, sequence: 1, active: true }, now + 40)
    expect(reviewAt(reordered)).toBe(reviewAt(bothClosed))

    const dreamMemory = await client.agentMemory.create({ data: {
      ...identity, key: 'dream-date-format', text: 'Use ISO dates.', quote: 'Use ISO dates.',
      sourceTurnId: turn.turnId, sourceRoomId: room, sourceCompletedAt: new Date(now - 60_000),
    } })
    const correction = 'From now on, use DD/MM/YYYY.'
    async function savedCorrectionChat(text = correction, finishedAt = new Date(Math.max(Date.now(), now + 100))) {
      const turnId = crypto.randomUUID()
      await client.agentActivityRun.create({ data: {
        ...identity, roomId: room, id: turnId, agentId: 'dream-test', agentName: 'Dreamer test',
        title: text, status: 'complete', source: 'manual', revision: 1,
        instruction: text, reply: 'Understood.', activities: [], commits: [], taskCommits: [],
        createdAt: finishedAt, updatedAt: finishedAt, finishedAt,
      } })
      return { ...identity, roomId: room, turnId }
    }
    const dream = await savedCorrectionChat()
    expect(await processDreamerTurn(db, env, dream, () => { throw new Error('Offline grace period was bypassed') })).toBe('defer')
    async function expirePresence() {
      await client.dreamerPresence.update({ where: { userId: owner }, data: { tabs: {}, offlineSince: new Date(Date.now() - DREAMER_OFFLINE_MS - 1000) } })
    }
    const propose = (quote: string, duringReview?: () => Promise<unknown>, kind: 'correct' | 'update' | 'add' = 'correct') => new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
      const userInput = prompt.find((entry) => entry.role === 'user')
      const input = JSON.parse(userInput?.content.find((entry) => entry.type === 'text')?.text ?? '{}')
      const chat = input.chats.findLastIndex((entry: { text: string }) => entry.text.includes(quote))
      await duringReview?.()
      return {
        usage: { inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 20, text: 20, reasoning: undefined } }, warnings: [],
        finishReason: { unified: 'stop', raw: undefined },
        content: [{ type: 'text', text: JSON.stringify({ changes: [kind === 'add' ? { kind, key: 'dream-new-preference', chat, quote } : { kind, memoryId: dreamMemory.id, chat, quote }] }) }],
      }
    } })
    await expirePresence()
    expect(await processDreamerTurn(db, env, dream, () => propose(correction, () =>
      recordPresence(db, owner, { tabId: crypto.randomUUID(), sequence: 1, active: true })))).toBe('defer')
    expect((await listMemories(db, identity))[0]?.text).toBe('Use ISO dates.')
    expect(await dreamerHistory(db, identity)).toEqual([])

    await expirePresence()
    expect(await processDreamerTurn(db, env, dream, () => propose(correction, () =>
      client.roomMember.delete({ where: sourceMembership })))).toBe('complete')
    await client.roomMember.create({ data: { organizationId: org, roomId: room, organizationMemberId: owner, role: 'OWNER' } })
    expect((await listMemories(db, identity))[0]?.text).toBe('Use ISO dates.')

    expect(await processDreamerTurn(db, env, await savedCorrectionChat(), () => propose('Fabricated evidence.'))).toBe('complete')
    expect((await listMemories(db, identity))[0]?.text).toBe('Use ISO dates.')
    const supported = await savedCorrectionChat()
    expect(await processDreamerTurn(db, env, supported, () => propose(correction))).toBe('complete')
    expect((await listMemories(db, identity))[0]?.text).toBe(correction)
    const historyBeforeUndo = await dreamerHistory(db, identity)
    expect(historyBeforeUndo[0]).toMatchObject({ quote: correction, previousText: 'Use ISO dates.', canUndo: true })
    expect(await dreamerHistory(db, { ...identity, userId: teammate })).toEqual([])
    expect(await undoDreamerCorrection(db, identity, historyBeforeUndo[0].id)).toBe(true)
    expect((await listMemories(db, identity))[0]?.text).toBe('Use ISO dates.')
    expect(await processDreamerTurn(db, env, supported, () => { throw new Error('Dreamer reprocessed the same turn') })).toBe('complete')

    const detail = 'From now on, use DD/MM/YYYY in invoices and reports.'
    const addition = 'Always use plain-text headings in my reports.'
    const otherDay = 'Yesterday-only content must stay outside this review.'
    await savedCorrectionChat(otherDay, new Date(now - 86_400_000))
    const later = new Date(Date.now() + 2000)
    const updateTurn = await savedCorrectionChat(detail, later)
    const addTurn = await savedCorrectionChat(addition, new Date(later.getTime() + 1))
    const dailyModel = new MockLanguageModelV4({ doGenerate: async ({ prompt }) => {
      const input = JSON.parse(prompt.find((entry) => entry.role === 'user')?.content.find((entry) => entry.type === 'text')?.text ?? '{}')
      const indexOf = (text: string) => input.chats.findIndex((entry: { text: string }) => entry.text === text)
      expect(indexOf(otherDay)).toBe(-1)
      expect(indexOf(detail)).toBeGreaterThanOrEqual(0)
      expect(indexOf(addition)).toBeGreaterThan(indexOf(detail))
      expect(input.memories).toContainEqual(expect.objectContaining({ id: dreamMemory.id, updatedToday: true }))
      return {
        usage: { inputTokens: { total: 50, noCache: 50, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 20, text: 20, reasoning: undefined } }, warnings: [],
        finishReason: { unified: 'stop', raw: undefined },
        content: [{ type: 'text', text: JSON.stringify({ changes: [
          { kind: 'update', memoryId: dreamMemory.id, chat: indexOf(detail), quote: detail },
          { kind: 'add', key: 'plain-text-headings', chat: indexOf(addition), quote: addition },
        ] }) }],
      }
    } })
    expect(await processDreamerTurn(db, env, updateTurn, () => dailyModel)).toBe('complete')
    expect((await listMemories(db, identity)).map((memory) => memory.text)).toEqual(expect.arrayContaining([detail, addition]))
    expect(await processDreamerTurn(db, env, addTurn, () => { throw new Error('A reviewed daily batch ran twice') })).toBe('complete')
    const additionHistory = (await dreamerHistory(db, identity)).find((item) => item.kind === 'add')
    expect(additionHistory).toMatchObject({ quote: addition, canUndo: true })
    expect(await undoDreamerCorrection(db, identity, additionHistory!.id)).toBe(true)
    expect((await listMemories(db, identity)).map((memory) => memory.text)).not.toContain(addition)

    // Losing access also hides already-generated knowledge, including history.
    await client.roomMember.delete({ where: { roomId_organizationMemberId: { roomId: room, organizationMemberId: owner } } })
    expect((await own.list('PERSONAL')).sources[0].entry).toBeNull()
    await expect(own.history('PERSONAL', personal.id)).rejects.toThrow('unavailable')
  } finally {
    await client.document.updateMany({ where: { organizationId: org }, data: { currentVersionId: null } })
    await client.organization.deleteMany({ where: { id: { in: [org, otherOrg] } } })
    await client.user.deleteMany({ where: { id: { in: [owner, teammate] } } })
    await client.$disconnect()
  }
}, 60_000)
