import { createDatabase, type Database } from '../../db'
import type { Bindings } from '../../env'
import { wakeDreamer } from './events'
import { reconcile } from './queue'

export async function recoverDreamer(env: Bindings) {
  if (!env.DREAMER) return
  const db = createDatabase(env.DATABASE_URL)
  try {
    await reconcile(db)
    const users = await dueAccounts(db)
    const results = await Promise.allSettled(users.map(({ userId }) => wakeDreamer(env, userId)))
    if (results.some((r) => r.status === 'rejected')) console.error('Dreamer dispatch failed. Pending jobs remain queued.')
  } finally {
    await db.$disconnect()
  }
}

export async function dueAccounts(db: Database) {
  return await db.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM (
        SELECT j."userId", j."nextAt" AS due FROM "dreamerJob" j
        LEFT JOIN "dreamerSettings" s USING ("organizationId","userId")
        WHERE j.state IN ('pending','waiting','retry') AND j."nextAt" <= now() AND s.paused IS NOT TRUE
        UNION ALL
        SELECT "userId", "leaseUntil" FROM "dreamerRun" WHERE state='processing' AND "leaseUntil" <= now()
      ) work GROUP BY "userId" ORDER BY min(due) LIMIT 40`
}
