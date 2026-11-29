import type { Database } from '../db'
import type { Bindings } from '../env'
import type { Prisma } from '../generated/prisma/client'

type SourceFilter = { sourceId: string } | { knowledgeBaseId: string } | { organizationId: string; roomId: string; documentId: string }

export async function wakeKnowledgeWorker(env: Bindings, name: string, path: string, body: unknown) {
  const namespace = env.KNOWLEDGE_WORKER
  if (!namespace) throw new Error('Knowledge worker is unavailable.')
  const worker = namespace.get(namespace.idFromName(name))
  const response = await worker.fetch(new Request(`https://knowledge.internal/${path}`, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  }))
  await response.body?.cancel()
  if (!response.ok) throw new Error('Knowledge worker did not accept the event.')
}

export async function queueTaggedSource(tx: Prisma.TransactionClient, sourceId: string) {
  // A newer event supersedes a previous run even if its model call is in flight.
  await tx.$queryRaw`SELECT id FROM "knowledgeSource" WHERE id = ${sourceId} FOR UPDATE`
  const source = await tx.knowledgeSource.findUnique({ where: { id: sourceId }, include: {
    base: { select: { enabled: true } }, document: { select: { currentVersionId: true } },
  } })
  if (!source || source.revokedAt || !source.base.enabled) return null
  const active = { sourceId, status: { in: ['pending', 'running'] } }
  await tx.knowledgeRun.updateMany({ where: { ...active, sourceRevision: { not: source.revision } }, data: {
    status: 'cancelled', findings: [], finishedAt: new Date(), leaseToken: null, leaseExpiresAt: null,
  } })
  const existing = await tx.knowledgeRun.findFirst({ where: active, select: { id: true } })
  if (existing) return existing.id
  if (source.lastProcessedRevision === source.revision &&
    (!source.document || source.lastProcessedVersionId === source.document.currentVersionId)) return null
  const run = await tx.knowledgeRun.create({ data: { sourceId, sourceRevision: source.revision, trigger: 'event' }, select: { id: true } })
  return run.id
}

async function dispatchSource(env: Bindings, sourceId: string) {
  const wake = () => wakeKnowledgeWorker(env, `source:${sourceId}`, 'source', { sourceId })
  try { await wake() }
  catch { await wake() }
}

export async function dispatchTaggedSources(db: Database, env: Bindings, filter: SourceFilter) {
  let after: string | undefined
  for (;;) {
    const where = 'sourceId' in filter ? { id: filter.sourceId } : filter
    const rows: { id: string }[] = await db.knowledgeSource.findMany({
      where: { AND: [where, { revokedAt: null, ...(after ? { id: { gt: after } } : {}) }] },
      orderBy: { id: 'asc' }, take: 25, select: { id: true },
    })
    const results = await Promise.allSettled(rows.map(({ id }) => dispatchSource(env, id)))
    if (results.some((result) => result.status === 'rejected')) throw new Error('Some Knowledge checks could not be dispatched.')
    if (rows.length < 25) return
    after = rows.at(-1)?.id
  }
}

export async function notifyTaggedDocument(db: Database, env: Bindings, scope: { organizationId: string; roomId: string; documentId: string }) {
  if (!env.KNOWLEDGE_WORKER) return
  try { await dispatchTaggedSources(db, env, scope) }
  catch { console.error('Saved document Knowledge dispatch failed. Refresh the Knowledge bucket to retry.') }
}
