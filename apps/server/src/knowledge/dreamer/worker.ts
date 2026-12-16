import { DurableObject } from 'cloudflare:workers'
import { createDatabase } from '../../db'
import type { Bindings } from '../../env'
import { scheduleEarlierAlarm } from '../../room-alarm'
import type { DreamerTurn } from './events'
import { recordPresence, type PresenceSignal } from './presence'
import { nextWake } from './queue'
import { processNext } from './review'

export class Dreamer extends DurableObject<Bindings> {
  async fetch(request: Request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const path = new URL(request.url).pathname
    const { userId, ...signal } = await request.json<PresenceSignal & { userId: string }>()
    if (path === '/presence') {
      const db = createDatabase(this.env.DATABASE_URL)
      try {
        await recordPresence(db, userId, signal)
        // Closing a tab can shorten the wait. Never bypass provider backoff.
        if (signal.active) {
          // Re-arm a lost local alarm on reconnect, including when cron is unavailable.
          if (signal.sequence > 1 || (await this.ctx.storage.getAlarm()) !== null || !(await nextWake(db, userId))) {
            return new Response(null, { status: 204 })
          }
        } else await db.dreamerJob.updateMany({ where: { userId, state: 'waiting' }, data: { nextAt: new Date() } })
      } finally {
        await db.$disconnect()
      }
    } else if (path !== '/turn') return new Response(null, { status: 404 })
    await this.ctx.storage.transaction(async (tx) => {
      await tx.put('userId', userId)
      await scheduleEarlierAlarm(tx, Date.now() + 100)
    })
    return new Response(null, { status: 202 })
  }

  async alarm() {
    const storage = this.ctx.storage
    const legacy = await storage.list<{ turn: DreamerTurn }>({ prefix: 'review:', limit: 50 })
    const userId = (await storage.get<string>('userId')) ?? legacy.values().next().value?.turn.userId
    if (!userId) return
    const db = createDatabase(this.env.DATABASE_URL)
    try {
      if (legacy.size) {
        // Import old alarm payloads before retiring their storage keys.
        for (const [key, { turn }] of legacy) {
          // Old alarms were emitted only for finalized server turns. Mark the
          // exact source and let the normal trigger check consent and receipts.
          if (turn.roomId === null) {
            await db.$executeRaw`UPDATE "hubTurn" SET "dreamerEligible"=true
              WHERE "organizationId"=${turn.organizationId} AND "userId"=${userId}
              AND id=${turn.turnId}::uuid AND "claimToken" IS NULL`
          } else {
            await db.$executeRaw`UPDATE "agentActivityRun" SET "dreamerEligible"=true
              WHERE "organizationId"=${turn.organizationId} AND "userId"=${userId}
              AND "roomId"=${turn.roomId} AND id=${turn.turnId} AND status='complete' AND source='manual'`
          }
          await storage.delete(key)
        }
        await storage.put('userId', userId)
      }
      await processNext(db, this.env, userId)
      const next = legacy.size === 50 ? new Date() : await nextWake(db, userId)
      if (next) await storage.transaction((tx) => scheduleEarlierAlarm(tx, Math.max(next.getTime(), Date.now() + 1000)))
    } finally {
      await db.$disconnect()
    }
  }
}
