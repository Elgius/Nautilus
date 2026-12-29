import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { Database } from '../../db'
import type { KnowledgeIdentity } from '../service'
import { memoryEnabled } from '../memory'
import { defaults, lockPresence } from './presence'
import { queued, reconcile } from './queue'
import { dreamerHistory } from './review'

export const controlInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('settings'),
    paused: z.boolean(),
    idleMinutes: z.number().int().min(1).max(240),
    offlineMinutes: z.number().int().min(1).max(240),
    maxWaitHours: z.number().int().min(1).max(168),
  }),
  z.strictObject({ action: z.enum(['now', 'recover', 'retry']) }),
])

export async function control(db: Database, owner: KnowledgeIdentity, input: z.infer<typeof controlInput>) {
  return db.$transaction(
    async (tx) => {
      await lockPresence(tx, owner.userId)
      const where = { organizationId_userId: owner }
      if (input.action === 'settings') {
        const { paused, idleMinutes, offlineMinutes, maxWaitHours } = input
        const data = { paused, idleMinutes, offlineMinutes, maxWaitHours }
        await tx.dreamerSettings.upsert({ where, create: { ...owner, ...data }, update: data })
        await tx.dreamerJob.updateMany({ where: { ...owner, state: 'waiting' }, data: { nextAt: new Date() } })
        return 0
      }
      if ((await tx.dreamerSettings.findUnique({ where }))?.paused || !(await memoryEnabled(tx, owner))) {
        throw new HTTPException(409, { message: 'Enable personal memory and resume Dreamer before starting a review.' })
      }
      if (input.action === 'recover') return reconcile(tx, owner)
      const retry = input.action === 'retry'
      const result = await tx.dreamerJob.updateMany({
        // Scheduled retries belong to the worker. A manual attempt must
        // respect Retry-After even when the automatic budget is exhausted.
        where: { ...owner, ...(retry
          ? { state: 'needs_attention', nextAt: { lte: new Date() } }
          : { state: { in: ['waiting', 'pending'] } }) },
        data: { state: 'pending', trigger: 'manual', nextAt: new Date() },
      })
      return result.count
    },
    { timeout: 15_000 },
  )
}

export async function dashboard(db: Database, owner: KnowledgeIdentity, cursor?: string) {
  const [settings, enabled, groups, last, reviewed, corrections, runs, changes] = await Promise.all([
    db.dreamerSettings.findUnique({
      where: { organizationId_userId: owner },
      select: { paused: true, idleMinutes: true, offlineMinutes: true, maxWaitHours: true },
    }),
    memoryEnabled(db, owner),
    db.dreamerJob.groupBy({
      by: ['state'],
      where: { ...owner, state: { in: [...queued, 'processing', 'needs_attention'] } },
      _count: true,
      _min: { nextAt: true },
    }),
    db.dreamerRun.findFirst({
      where: { ...owner, state: 'completed' },
      orderBy: { finishedAt: 'desc' },
      select: { finishedAt: true },
    }),
    db.dreamerReview.count({ where: owner }),
    dreamerHistory(db, owner),
    db.dreamerRun.findMany({
      where: owner,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: 21,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        state: true,
        trigger: true,
        startedAt: true,
        finishedAt: true,
        outcomes: true,
        modelMs: true,
        queueMs: true,
        tokens: true,
        error: true,
        attempts: { select: { outcome: true, number: true } },
      },
    }),
    db.dreamerCorrection.count({ where: { memory: owner, undoneAt: null } }),
  ])
  const counts = Object.fromEntries(groups.map((g) => [g.state, g._count]))
  const nextAt = groups.flatMap((g) => (queued.includes(g.state) && g._min.nextAt ? [g._min.nextAt.toISOString()] : [])).sort()[0]
  const retryAt = groups.find((g) => g.state === 'retry')?._min.nextAt
  const manualRetryAt = groups.find((g) => g.state === 'needs_attention')?._min.nextAt
  return {
    manualRetryAt: manualRetryAt && manualRetryAt > new Date() ? manualRetryAt : undefined,
    retryAt,
    enabled,
    settings: settings ?? defaults,
    counts,
    nextAt,
    last: last?.finishedAt,
    reviewed,
    corrections,
    changes,
    runs: runs.slice(0, 20).map((run) => ({ ...run, queueMs: Number(run.queueMs) })),
    next: runs.length > 20 ? runs[19].id : null,
  }
}
