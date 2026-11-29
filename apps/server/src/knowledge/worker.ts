import { DurableObject } from 'cloudflare:workers'
import { createDatabase } from '../db'
import type { Bindings } from '../env'
import { LEASE_MS, processKnowledgeStep } from './runner'

import { queueTaggedSource, wakeKnowledgeWorker } from './dispatch'
import { processMemoryTurn } from './memory'
import type { MemoryTurn } from './memory-context'
import { deleteMemoryTurn, readMemoryTurn, storeMemoryTurn } from './memory-storage'

/** The binding accepts internal events only. Alarms checkpoint and retry accepted work. */
export class KnowledgeWorker extends DurableObject<Bindings> {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname
    if (request.method !== 'POST') return new Response(null, { status: 404 })
    if (path === '/source') {
      const { sourceId } = await request.json<{ sourceId: string }>()
      if (typeof sourceId !== 'string' || !/^[\da-f-]{36}$/i.test(sourceId)) return new Response(null, { status: 400 })
      await this.ctx.storage.transaction(async (tx) => {
        await tx.put('sourceEvent', { sourceId, token: crypto.randomUUID() })
        if (await tx.getAlarm() === null) await tx.setAlarm(Date.now() + 100)
      })
      return new Response(null, { status: 202 })
    }
    if (path === '/memory') {
      const turn = await request.json<MemoryTurn>()
      await this.ctx.storage.transaction(async (tx) => {
        if (await tx.get('memoryDone') || await tx.get('memoryTurn')) return
        await storeMemoryTurn(tx, 'memoryTurn', turn)
        await tx.setAlarm(Date.now() + 100)
      })
      return new Response(null, { status: 202 })
    }
    if (path !== '/wake') return new Response(null, { status: 404 })
    const { runId } = await request.json<{ runId: string }>()
    if (typeof runId !== 'string' || !/^[\da-f-]{36}$/i.test(runId)) return new Response(null, { status: 400 })
    await this.ctx.storage.transaction(async (tx) => {
      const existing = await tx.get<string>('runId')
      if (existing && existing !== runId) throw new Error('Run identity mismatch.')
      await tx.put('runId', runId)
      if (await tx.getAlarm() === null) await tx.setAlarm(Date.now() + 100)
    })
    return Response.json({ accepted: true }, { status: 202 })
  }
  async alarm() {
    const source = await this.ctx.storage.get<{ sourceId: string; token: string }>('sourceEvent')
    if (source) {
      await this.ctx.storage.setAlarm(Date.now() + 30_000)
      const db = createDatabase(this.env.DATABASE_URL)
      try {
        const runId = await db.$transaction((tx) => queueTaggedSource(tx, source.sourceId))
        if (runId) await wakeKnowledgeWorker(this.env, runId, 'wake', { runId })
        await this.ctx.storage.transaction(async (tx) => {
          const current = await tx.get<typeof source>('sourceEvent')
          if (current?.token === source.token) {
            await tx.delete('sourceEvent')
            await tx.deleteAlarm()
          } else if (current) await tx.setAlarm(Date.now() + 100)
        })
      } finally { await db.$disconnect() }
      return
    }
    const turn = await readMemoryTurn(this.ctx.storage, 'memoryTurn')
    if (turn) {
      await this.ctx.storage.setAlarm(Date.now() + 65_000)
      const db = createDatabase(this.env.DATABASE_URL)
      try {
        await processMemoryTurn(db, this.env, turn)
        await this.finishMemory()
      } catch {
        const failed = (await this.ctx.storage.get<number>('memoryAttempts') ?? 0) + 1
        if (failed >= 3) {
          console.error('Memory extraction failed after three attempts.')
          await this.finishMemory()
        } else await this.ctx.storage.transaction(async (tx) => {
          await tx.put('memoryAttempts', failed)
          await tx.setAlarm(Date.now() + failed * 60_000)
        })
      } finally { await db.$disconnect() }
      return
    }
    const runId = await this.ctx.storage.get<string>('runId')
    if (!runId) return
    // Keep a watchdog alarm while model/network I/O runs. Repeated event deliveries
    // cannot schedule a second alarm that consumes this run's next checkpoint.
    await this.ctx.storage.setAlarm(Date.now() + LEASE_MS + 1000)
    const db = createDatabase(this.env.DATABASE_URL)
    try {
      const nextAt = await processKnowledgeStep(db, this.env, runId)
      if (nextAt) await this.ctx.storage.setAlarm(nextAt)
      else {
        const run = await db.knowledgeRun.findUnique({ where: { id: runId }, select: { status: true, leaseExpiresAt: true, nextAttemptAt: true } })
        if (run?.status === 'running' && run.leaseExpiresAt) await this.ctx.storage.setAlarm(run.leaseExpiresAt.getTime() + 1000)
        else if (run?.status === 'pending') await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, run.nextAttemptAt.getTime()))
        else await this.ctx.storage.transaction(async (tx) => { await tx.deleteAlarm(); await tx.delete('runId') })
      }
    } finally { await db.$disconnect() }
  }
  private async finishMemory() {
    await this.ctx.storage.transaction(async (tx) => {
      await deleteMemoryTurn(tx, 'memoryTurn')
      await tx.delete('memoryAttempts')
      await tx.put('memoryDone', true)
      await tx.deleteAlarm()
    })
  }
}
