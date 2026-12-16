import type { Database } from '../../db'
import type { Prisma } from '../../generated/prisma/client'
import type { KnowledgeIdentity } from '../service'
import { dreamerDay } from './day'
import { defaults, lockPresence, reviewAt } from './presence'
import { batchSize, retryPlan, type classify } from './retry'

type Tx = Prisma.TransactionClient
export const queued = ['pending', 'waiting', 'retry']
const leaseMs = 150_000

// Keep legacy receipts authoritative. Backfill older chats only on explicit request.
export async function reconcile(db: Tx, owner?: KnowledgeIdentity) {
  const org = owner?.organizationId ?? null,
    user = owner?.userId ?? null
  // Explicit recovery can also reopen access skips. The view rechecks
  // membership, consent, eligibility and receipts before reusing the job.
  const reopened = owner ? await db.$executeRaw`
    WITH restored AS (
      SELECT j.id FROM "dreamerJob" j
      JOIN "dreamerUnreviewed" c USING ("organizationId","userId","turnKey","sourceAt")
      WHERE j."organizationId"=${org} AND j."userId"=${user}
        AND j.state='skipped' AND j."lastError"='room_access'
      ORDER BY j."sourceAt", j.id LIMIT 250
    )
    UPDATE "dreamerJob" SET state='pending', trigger='recovery', "lastError"=NULL, "completedAt"=NULL, "nextAt"=now()
    WHERE id IN (SELECT id FROM restored)` : 0
  const inserted = await db.$executeRaw`
    INSERT INTO "dreamerJob" (id,"organizationId","userId","roomId","turnId","sourceAt","turnKey",trigger)
    SELECT gen_random_uuid(), c.*, 'recovery' FROM "dreamerMissing" c
    WHERE ( ${org}::text IS NULL AND "sourceAt" >= '2026-11-29T13:00:00Z' OR
      ("organizationId"=${org} AND "userId"=${user}) )
    ORDER BY "sourceAt" LIMIT ${250 - reopened} ON CONFLICT DO NOTHING`
  return reopened + inserted
}

async function fail(tx: Tx, id: string, error: ReturnType<typeof classify>) {
  const jobs = await tx.dreamerJob.findMany({ where: { leaseId: id } })
  const finishedAt = new Date()
  for (const job of jobs) {
    const data = retryPlan(job.failures, error)
    await tx.dreamerJob.update({ where: { id: job.id }, data })
    await tx.dreamerAttempt.update({ where: { runId_jobId: { runId: id, jobId: job.id } }, data: { outcome: data.state } })
  }
  await tx.dreamerRun.update({ where: { id }, data: { state: 'failed', finishedAt, error: error.category } })
}

export async function failRun(db: Database, run: { id: string; userId: string }, error: ReturnType<typeof classify>) {
  await db.$transaction(
    async (tx) => {
      await lockPresence(tx, run.userId)
      if (await tx.dreamerRun.findFirst({ where: { id: run.id, state: 'processing' } })) await fail(tx, run.id, error)
    },
    { timeout: 15_000 },
  )
}

export async function renew(db: Database, id: string) {
  const now = new Date()
  return (
    (
      await db.dreamerRun.updateMany({
        where: { id, state: 'processing', leaseUntil: { gt: now } },
        data: { leaseUntil: new Date(now.getTime() + leaseMs) },
      })
    ).count > 0
  )
}

export async function claim(db: Database, userId: string) {
  return db.$transaction(
    async (tx) => {
      await lockPresence(tx, userId)
      const now = new Date()
      const active = await tx.dreamerRun.findFirst({ where: { userId, state: 'processing' } })
      if (active) {
        if (active.leaseUntil > now) return
        await fail(tx, active.id, { category: 'interrupted' })
      }
      const presence = await tx.dreamerPresence.findUnique({ where: { userId } })
      const due = {
        userId,
        state: { in: queued },
        nextAt: { lte: now },
        member: { OR: [{ dreamerSettings: null }, { dreamerSettings: { paused: false } }] },
      }
      const first = await tx.dreamerJob.findFirst({ where: due, orderBy: [{ nextAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] })
      if (!first) return
      const identity = { userId, organizationId: first.organizationId }
      const settings = (await tx.dreamerSettings.findUnique({ where: { organizationId_userId: identity } })) ?? defaults
      const manual = first.trigger === 'manual'
      const idle = presence ? reviewAt(presence, settings) : first.createdAt.getTime() + settings.offlineMinutes * 60_000
      const deadline = first.createdAt.getTime() + settings.maxWaitHours * 3600_000
      if (!manual && Math.min(idle, deadline) > now.getTime()) {
        await tx.dreamerJob.updateMany({
          where: { ...due, ...identity, trigger: { not: 'manual' }, createdAt: { gte: first.createdAt } },
          data: { state: 'waiting', nextAt: new Date(Math.min(idle, deadline)) },
        })
        return
      }
      const day = dreamerDay(first.sourceAt, presence?.timeZone ?? 'UTC')
      const jobs = await tx.dreamerJob.findMany({
        where: {
          ...due,
          ...identity,
          trigger: first.trigger,
          failures: first.failures,
          sourceAt: { gte: day.start, lt: day.end },
          ...(!manual && idle > now.getTime()
            ? { createdAt: { lte: new Date(now.getTime() - settings.maxWaitHours * 3600_000) } }
            : {}),
        },
        orderBy: [{ nextAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take: batchSize(first.failures),
      })
      if (!jobs.length) return
      const run = await tx.dreamerRun.create({
        data: {
          ...identity,
          trigger: first.failures
            ? 'retry'
            : manual
              ? 'manual'
              : deadline <= now.getTime()
                ? 'max_wait'
                : first.trigger === 'recovery'
                  ? 'recovery'
                  : 'idle',
          startedAt: now,
          leaseUntil: new Date(now.getTime() + leaseMs),
          queueMs: BigInt(Math.max(0, now.getTime() - first.createdAt.getTime())),
        },
      })
      await tx.dreamerJob.updateMany({
        where: { id: { in: jobs.map((job) => job.id) } },
        data: { state: 'processing', leaseId: run.id },
      })
      await tx.dreamerAttempt.createMany({ data: jobs.map((job) => ({ runId: run.id, jobId: job.id, number: job.failures + 1 })) })
      return { run, jobs, identity, day }
    },
    { timeout: 15_000 },
  )
}

export type Batch = NonNullable<Awaited<ReturnType<typeof claim>>>

export async function nextWake(db: Database, userId: string) {
  const active = await db.dreamerRun.findFirst({ where: { userId, state: 'processing' } })
  if (active) return active.leaseUntil
  return (
    await db.dreamerJob.findFirst({
      where: { userId, state: { in: queued }, member: { OR: [{ dreamerSettings: null }, { dreamerSettings: { paused: false } }] } },
      orderBy: { nextAt: 'asc' },
      select: { nextAt: true },
    })
  )?.nextAt
}
