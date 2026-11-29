import { DurableObject } from 'cloudflare:workers'
import { createDatabase } from '../../db'
import type { Bindings } from '../../env'
import { scheduleEarlierAlarm } from '../../room-alarm'
import { turnKey, type DreamerTurn } from './events'
import { DREAMER_OFFLINE_MS, lockPresence, recordPresence, reviewAt, type PresenceSignal } from './presence'
import { processDreamerTurn } from './review'

const jobs = 'review:'
type Job = { turn: DreamerTurn; acceptedAt: number; attempts: number }

export class Dreamer extends DurableObject<Bindings> {
  async fetch(request: Request) {
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const path = new URL(request.url).pathname
    if (path === '/turn') {
      const turn = await request.json<DreamerTurn>()
      const key = jobs + JSON.stringify([turn.organizationId, turnKey(turn)])
      await this.ctx.storage.transaction(async (tx) => {
        if (await tx.get(key)) return
        const acceptedAt = Date.now()
        await tx.put<Job>(key, { turn, acceptedAt, attempts: 0 })
        if (await tx.getAlarm() === null) await tx.setAlarm(acceptedAt + 100)
      })
      return new Response(null, { status: 202 })
    }
    if (path !== '/presence') return new Response(null, { status: 404 })
    const { userId, ...signal } = await request.json<PresenceSignal & { userId: string }>()
    const db = createDatabase(this.env.DATABASE_URL)
    try {
      const row = await recordPresence(db, userId, signal)
      await this.ctx.storage.transaction(async (tx) => {
        if ((await tx.list({ prefix: jobs, limit: 1 })).size) await scheduleEarlierAlarm(tx, reviewAt(row))
      })
      return new Response(null, { status: 204 })
    } finally { await db.$disconnect() }
  }

  async alarm() {
    const [entry] = await this.ctx.storage.list<Job>({ prefix: jobs, limit: 1 })
    if (!entry) return
    const [key, job] = entry
    const { userId } = job.turn
    await this.ctx.storage.setAlarm(Date.now() + 90_000)
    const db = createDatabase(this.env.DATABASE_URL)
    let nextAt: number
    let remove = false
    try {
      // Non-browser clients may have saved a turn without opening Nautilus.
      // Create an offline baseline once, while preserving existing presence.
      const row = await db.dreamerPresence.findUnique({ where: { userId } }) ?? await db.$transaction(async (tx) => {
        await lockPresence(tx, userId)
        return tx.dreamerPresence.upsert({
          where: { userId }, update: {},
          create: { userId, tabs: {}, generation: 0, offlineSince: new Date(job.acceptedAt) },
        })
      })
      nextAt = reviewAt(row)
      if (nextAt <= Date.now()) {
        remove = await processDreamerTurn(db, this.env, job.turn) === 'complete'
        const current = await db.dreamerPresence.findUnique({ where: { userId } })
        nextAt = current ? reviewAt(current) : Date.now() + DREAMER_OFFLINE_MS
      }
    } catch {
      job.attempts++
      remove = job.attempts >= 3
      nextAt = remove ? Date.now() : Date.now() + job.attempts * 60_000
      if (remove) console.error('Dreamer could not review a chat after three attempts.')
      else await this.ctx.storage.put(key, job)
    } finally { await db.$disconnect() }
    await this.ctx.storage.transaction(async (tx) => {
      if (remove) await tx.delete(key)
      if (!(await tx.list({ prefix: jobs, limit: 1 })).size) await tx.deleteAlarm()
      else await tx.setAlarm(Math.max(nextAt, Date.now() + 1000))
    })
  }
}
