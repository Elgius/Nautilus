import type { Database } from '../db'
import { createDocumentService, type DocumentScope } from '../documents/document-service'
import type { Bindings } from '../env'
import { documentChunks, type Chunk } from '../knowledge/content'
import { storageConfigured } from '../storage'

export function hubDocumentPassages(content: unknown): Chunk[] {
  return documentChunks(content).flatMap(({ locator, text }) => {
    const passages: Chunk[] = []
    for (let start = 0; start < text.length;) {
      const limit = Math.min(start + 2400, text.length)
      let end = limit
      if (limit < text.length) {
        const boundary = Math.max(text.lastIndexOf('\n', limit), text.lastIndexOf(' ', limit))
        if (boundary > start + 1200) end = boundary + 1
        else if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--
      }
      const body = text.slice(start, end).replaceAll('\0', '').replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
      if (body.trim()) passages.push({ locator: end - start === text.length ? locator : `${locator}, passage ${passages.length + 1}`, text: body })
      start = end
    }
    return passages
  })
}

// Current versions without a matching index row act as the queue, including existing saves.
// A short claim releases document locks before fetching the stored snapshots.
export async function indexHubDocuments(db: Database, env: Bindings) {
  if (!storageConfigured(env)) return
  const retryAt = new Date(Date.now() + 5 * 60_000)
  const claimed = await db.$queryRaw<(DocumentScope & { versionId: string })[]>`
    WITH due AS (
      SELECT d.id, d."currentVersionId" FROM "document" d
      LEFT JOIN "hubDocumentIndex" i ON i."documentId" = d.id
      WHERE d."currentVersionId" IS NOT NULL AND (
        i."documentId" IS NULL OR i."versionId" <> d."currentVersionId" OR (NOT i.ready AND i."retryAt" <= now())
      )
      ORDER BY d."updatedAt", d.id LIMIT 8 FOR UPDATE OF d SKIP LOCKED
    ), claimed AS (
      INSERT INTO "hubDocumentIndex" ("documentId", "versionId", "retryAt")
      SELECT id, "currentVersionId", ${retryAt} FROM due
      ON CONFLICT ("documentId") DO UPDATE SET "versionId" = EXCLUDED."versionId",
        ready = false, "retryAt" = EXCLUDED."retryAt"
      WHERE "hubDocumentIndex"."versionId" <> EXCLUDED."versionId"
        OR (NOT "hubDocumentIndex".ready AND "hubDocumentIndex"."retryAt" <= now())
      RETURNING "documentId", "versionId"
    )
    SELECT c.*, d."organizationId", d."roomId" FROM claimed c JOIN "document" d ON d.id = c."documentId"`
  const service = createDocumentService(db, env)
  const results = await Promise.allSettled(claimed.map(async (scope) => {
    const saved = await service.readDocument(scope)
    if (saved.currentVersionId !== scope.versionId) return
    const passages = hubDocumentPassages(saved.content)
    await db.$transaction(async (tx) => {
      const marked = await tx.hubDocumentIndex.updateMany({
        where: { documentId: scope.documentId, versionId: scope.versionId, retryAt, ready: false },
        data: { ready: true },
      })
      if (!marked.count) return
      await tx.hubDocumentPassage.deleteMany({ where: { documentId: scope.documentId } })
      for (let start = 0; start < passages.length; start += 100) {
        await tx.hubDocumentPassage.createMany({ data: passages.slice(start, start + 100).map(({ text: body, locator }, index) => ({
          documentId: scope.documentId, ordinal: start + index, locator, body,
        })) })
      }
    })
  }))
  if (results.some((result) => result.status === 'rejected')) throw new Error('Some Hub documents could not be indexed.')
}
