import { z } from 'zod'
import { isTimeZone } from './day'
import type { Database } from '../../db'
import type { Prisma } from '../../generated/prisma/client'

export const DREAMER_OFFLINE_MS = 30 * 60_000
const LEASE_MS = 75_000
export const presenceInput = z.strictObject({ tabId: z.uuid(), sequence: z.number().int().positive(), active: z.boolean(), timeZone: z.string().max(100).refine(isTimeZone).optional() })
export type PresenceSignal = z.infer<typeof presenceInput>
type Lease = { sequence: number; expires: number; retainUntil: number }
type Presence = { tabs: unknown; offlineSince: Date; generation: number }

export async function lockPresence(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${'nautilus:dreamer:' + userId}, 0))`
}

function tabs(row: Presence | null) { return (row?.tabs ?? {}) as Record<string, Lease> }

export function reviewAt(row: Presence) {
  const offlineAt = Math.max(row.offlineSince.getTime(), ...Object.values(tabs(row)).map((lease) => lease.expires))
  return offlineAt + DREAMER_OFFLINE_MS
}

export async function recordPresence(db: Database, userId: string, signal: PresenceSignal, now = Date.now()) {
  return db.$transaction(async (tx) => {
    await lockPresence(tx, userId)
    const row = await tx.dreamerPresence.findUnique({ where: { userId } })
    const previous = tabs(row)
    const last = previous[signal.tabId]
    if (row && last && last.sequence >= signal.sequence) return row
    const liveBefore = Object.values(previous).some((lease) => lease.expires > now)
    const retained = Object.fromEntries(Object.entries(previous).filter(([, value]) => value.retainUntil > now))
    retained[signal.tabId] = {
      sequence: signal.sequence, expires: signal.active ? now + LEASE_MS : Math.min(last?.expires ?? now, now),
      retainUntil: now + DREAMER_OFFLINE_MS,
    }
    const liveAfter = Object.values(retained).some((lease) => lease.expires > now)
    const lastExpiry = Math.max(row?.offlineSince.getTime() ?? now, ...Object.values(previous).map((lease) => lease.expires))
    const offlineSince = new Date(liveBefore && !liveAfter ? now : Math.min(now, lastExpiry))
    const generation = (row?.generation ?? 0) + (signal.active ? 1 : 0)
    const data = { tabs: retained, generation, offlineSince, timeZone: signal.active && signal.timeZone ? signal.timeZone : row?.timeZone ?? 'UTC' }
    return tx.dreamerPresence.upsert({ where: { userId }, create: { userId, ...data }, update: data })
  })
}
