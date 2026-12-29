import { queueDreamerTurn } from './knowledge/dreamer/events'
import { dispatchMemoryTurn, memoryEnabled, recallMemories } from './knowledge/memory'
import { authorizedHubHistory } from './agent-hub/knowledge'
import { personalAgentScope, registerPersonalRoomAgent } from './personal-agents'
import { SkillOperationError, errorDiagnostics } from './skill-operation-error'
import { agentErrorMessages } from '../../../shared/agent-errors'
import { archiveAgentRun } from './agent-activity'
import { DurableObject } from 'cloudflare:workers'
import { HTTPException } from 'hono/http-exception'
import type { Bindings } from './env'
import { createDatabase, type Database } from './db'
import { canChat, scheduledTaskAvailable, chatHistory, parseSend, saveChatMessage, type ChatIdentity } from './room-chat-service'
import { PrivateRoomAgents } from './private-room-agents'
import { streamRoomModerator } from './room-moderator'
import type { PrivateAgentEvent } from '../../../shared/room-chat'
import { agentAppearanceSelect } from './agents'
import { createAgentModel } from './ai'
import { acquireRoomWork, releaseRoomWork } from './documents/room-write-lock'
import { scheduleRoomAlarm } from './room-alarm'
import { generateRoomSuggestions, RoomSuggestions, suggestionHistory } from './room-suggestions'

type Attachment = { identity: ChatIdentity; window: number; count: number; readCount?: number }
export class RoomChat extends DurableObject<Bindings> {
  private privateAgents?: PrivateRoomAgents
  private suggestions?: RoomSuggestions
  private get suggestionService() {
    return this.suggestions ??= new RoomSuggestions({
      storage: this.ctx.storage,
      canAccess: (identity) => this.withDatabase(async (db) => Boolean(await canChat(db, identity))),
      history: (identity) => this.withDatabase((db) => suggestionHistory(db, identity)),
      generate: (messages) => generateRoomSuggestions(messages, createAgentModel(this.env)),
    })
  }
  private closeSocket(socket: WebSocket, code: number, reason?: string) {
    if (socket.readyState === WebSocket.OPEN) socket.close(code, reason)
  }
  private send(socket: WebSocket, event: object) {
    if (socket.readyState !== WebSocket.OPEN) return
    const payload = JSON.stringify(event)
    try { socket.send(payload) } catch { this.closeSocket(socket, 1011, 'Reconnect') }
  }
  private async withDatabase<T>(operation: (db: Database) => Promise<T>) {
    const db = createDatabase(this.env.DATABASE_URL)
    try { return await operation(db) } finally { await db.$disconnect() }
  }
  private get agentService() {
    return this.privateAgents ??= new PrivateRoomAgents({
      storage: this.ctx.storage,
      dispatchMemory: (turn) => dispatchMemoryTurn(this.env, turn),
      memoryEnabled: ({ organizationId, userId }) => this.withDatabase((db) => memoryEnabled(db, { organizationId, userId })),
      recallMemory: ({ organizationId, userId }, prompt) => this.withDatabase((db) => recallMemories(db, { organizationId, userId }, prompt)),
      filterHistory: (identity, jobs) => this.withDatabase((db) => authorizedHubHistory(db, identity, jobs)),
      archive: async (identity, job) => {
        await this.withDatabase((db) => archiveAgentRun(db, identity, job))
        if (!identity.scheduledDeliveryId && job.source !== 'scheduled' && job.status === 'complete' && !job.question && job.reply.trim()) {
          const { organizationId, roomId, userId } = identity
          await queueDreamerTurn(this.env, { organizationId, roomId, userId, turnId: job.id }).catch(() => console.error('Dreamer wake failed. Chat remains queued.'))
        }
      },
      profile: (identity, agentId) => this.withDatabase(async (db) => {
        return registerPersonalRoomAgent(db, identity, agentId)
      }),
      canAccess: (identity) => this.withDatabase(async (db) => Boolean(await canChat(db, identity))),
      acquire: (identity, token) => this.withDatabase((db) => acquireRoomWork(db, identity, token)),
      release: (identity, token) => this.withDatabase((db) => releaseRoomWork(db, identity, token)),
      stream: (profile, messages, signal, identity, run) => streamRoomModerator(this.env, identity, profile, messages, signal, run, (action) => this.withDatabase(action)),
      send: async (identity, event) => {
        if (identity.scheduledDeliveryId && event.type === 'agent.update') {
          const job = event.job
          await this.withDatabase((db) => db.schedulerDelivery.updateMany({ where: { id: identity.scheduledDeliveryId }, data: {
            executionState: job.status, ...(job.status === 'complete' || job.status === 'failed' ? { result: job.reply, executionError: job.error ?? null } : {}),
          } }))
        }
        await this.sendPrivate(identity, event)
      },
      changed: (identity) => this.withDatabase(async (db) => {
        const room = await db.room.findUnique({ where: { id: identity.roomId, organizationId: identity.organizationId },
          select: { agentWorkToken: true, agentWorkExpiresAt: true, documents: { select: { id: true, currentVersionId: true } } } })
        const locked = !!room?.agentWorkToken && !!room.agentWorkExpiresAt && room.agentWorkExpiresAt > new Date()
        const activity = await this.agentService.activity()
        await this.broadcast(db, { type: 'work.update', work: { ...activity, activities: activity.activities,
          locked, expiresAt: locked ? room!.agentWorkExpiresAt!.toISOString() : null,
          versions: Object.fromEntries((room?.documents ?? []).map((document) => [document.id, document.currentVersionId])) } })
      }),
      waitUntil: (task) => this.ctx.waitUntil(task),
    })
  }
  // Filter BEFORE doing any send. Private payloads never enter broadcast().
  private async sendPrivate(owner: ChatIdentity, event: PrivateAgentEvent) {
    const peers = this.ctx.getWebSockets().filter((peer) => {
      if (peer.readyState !== WebSocket.OPEN) return false
      const { identity } = peer.deserializeAttachment() as Attachment
      return identity.userId === owner.userId && identity.organizationId === owner.organizationId && identity.roomId === owner.roomId
    })
    if (!peers.length) return
    await this.withDatabase(async (db) => {
      // Same-session tabs share this delivery's check. Different sessions are
      // checked separately, and authorization is never cached across deliveries.
      const checks = new Map<string, ReturnType<typeof canChat>>()
      await Promise.all(peers.map(async (peer) => {
        const { identity } = peer.deserializeAttachment() as Attachment
        try {
          let allowed = checks.get(identity.sessionId)
          if (!allowed) { allowed = canChat(db, identity); checks.set(identity.sessionId, allowed) }
          if (!await allowed) { this.closeSocket(peer, 4003, 'Room access expired'); return }
          this.send(peer, event)
        } catch { this.closeSocket(peer, 1011, 'Reconnect') }
      }))
    })
  }
  private queue: Promise<void> = Promise.resolve()
  async fetch(request: Request) {
    const url = new URL(request.url)
    // Internal binding-only endpoint: the public Worker never forwards this path.
    // Load identity/content from the database, never from the request body.
    if (url.pathname === '/scheduler' && request.method === 'POST') {
      const { deliveryId, leaseToken } = await request.json<{ deliveryId: string; leaseToken: string }>()
      if (typeof deliveryId !== 'string' || typeof leaseToken !== 'string') return new Response('Invalid delivery', { status: 400 })
      return this.withDatabase(async (db) => {
        const delivery = await db.schedulerDelivery.findFirst({ where: { id: deliveryId, leaseToken, state: 'dispatching', leaseExpiresAt: { gt: new Date() } }, include: { schedule: { include: { event: true } } } })
        if (!delivery || delivery.schedule.state !== 'started') return new Response('Delivery unavailable', { status: 409 })
        const event = delivery.schedule.event
        const expectedId = this.env.ROOM_CHAT?.idFromName(JSON.stringify([event.organizationId, event.roomId]))
        if (!expectedId || !this.ctx.id.equals(expectedId)) return new Response('Wrong room', { status: 403 })
        const identity: ChatIdentity = { organizationId: event.organizationId, roomId: event.roomId, userId: event.ownerUserId, sessionId: '', scheduledDeliveryId: delivery.id }
        if (!await canChat(db, identity) || !await db.roomAgent.findFirst({ where: { organizationId: event.organizationId, roomId: event.roomId, agentId: delivery.agentId } })) return new Response('Access expired', { status: 403 })
        try {
          await this.agentService.invoke(identity, { requestId: delivery.id, agentId: delivery.agentId,
            instruction: `${event.taskId ? `Linked task ID: ${event.taskId}. Read its current state before acting.\n` : ''}Scheduled event: ${event.title}\nScheduled for: ${delivery.schedule.scheduledAt.toISOString()}\n\n${event.instruction}` }, { scheduled: true })
          return new Response(null, { status: 202 })
        } catch { return new Response('Queue unavailable', { status: 503 }) }
      })
    }
    if (url.pathname === '/scheduler-cancel' && request.method === 'POST') {
      const { identity, scheduleId, deliveryId } = await request.json<{ identity: ChatIdentity; scheduleId: string; deliveryId: string }>()
      return this.withDatabase(async (db) => {
        const expectedId = this.env.ROOM_CHAT?.idFromName(JSON.stringify([identity.organizationId, identity.roomId]))
        if (!expectedId || !this.ctx.id.equals(expectedId) || !await canChat(db, identity)) return Response.json({ error: 'Room access expired.' }, { status: 403 })
        const delivery = await db.schedulerDelivery.findFirst({ where: { id: deliveryId, scheduleId, schedule: { event: { organizationId: identity.organizationId, roomId: identity.roomId, ownerUserId: identity.userId } } } })
        if (!delivery) return Response.json({ error: 'Delivery not found.' }, { status: 404 })
        await this.agentService.cancel({ ...identity, scheduledDeliveryId: deliveryId }, deliveryId)
        return Response.json({ cancelled: true })
      })
    }
    // Internal binding only. Public HTTP routes derive identity from the live session.
    if (url.pathname === '/agent-hub' && request.method === 'POST') {
      const { identity, action, input } = await request.json<{ identity: ChatIdentity; action: string; input: Record<string, unknown> }>()
      const expectedId = this.env.ROOM_CHAT?.idFromName(JSON.stringify([identity.organizationId, identity.roomId]))
      if (!expectedId || !this.ctx.id.equals(expectedId) || !await this.withDatabase((db) => canChat(db, identity))) return Response.json({ error: 'Room access expired.' }, { status: 403 })
      try {
        if (action === 'history') return Response.json({ jobs: await this.agentService.history(identity) })
        if (action === 'invoke') await this.agentService.invoke(identity, input)
        else if (action === 'cancel' && typeof input.jobId === 'string') await this.agentService.cancel(identity, input.jobId)
        else if (action === 'confirm' && typeof input.jobId === 'string' && typeof input.confirmationId === 'string' && typeof input.approved === 'boolean') await this.agentService.confirm(identity, input.jobId, input.confirmationId, input.approved)
        else return Response.json({ error: 'Invalid agent action.' }, { status: 400 })
        return Response.json({ accepted: true }, { status: 202 })
      } catch { return Response.json({ error: 'Agent action could not be accepted. Check the request or reload its current state.' }, { status: 409 }) }
    }
    if (url.pathname === '/activity-history' && request.method === 'POST') {
      const identity = await request.json<ChatIdentity>()
      const expectedId = this.env.ROOM_CHAT?.idFromName(JSON.stringify([identity.organizationId, identity.roomId]))
      if (!expectedId || !this.ctx.id.equals(expectedId) || !await this.withDatabase((db) => canChat(db, identity))) return new Response('Forbidden', { status: 403 })
      const synced = await this.agentService.archiveHistory(identity)
      return Response.json({ synced }, { status: synced ? 200 : 503 })
    }
    if (url.pathname === '/work' && request.method === 'GET') {
      return Response.json(await this.agentService.activity(), { headers: { 'Cache-Control': 'no-store' } })
    }
    if (url.pathname === '/suggestions' && request.method === 'POST') {
      const identity = await request.json<ChatIdentity>()
      try {
        return Response.json(await this.suggestionService.get(identity), { headers: { 'Cache-Control': 'no-store' } })
      } catch (error) {
        const status = error instanceof HTTPException ? error.status : 503
        return Response.json({ error: 'Chat suggestions are unavailable.' }, { status, headers: { 'Cache-Control': 'no-store' } })
      }
    }
    if (url.pathname === '/ticket' && request.method === 'POST') {
      const identity = await request.json<ChatIdentity>()
      const ticket = crypto.randomUUID()
      // Tickets are never exposed as long-lived session credentials.
      const tickets = await this.ctx.storage.list<{ expires: number }>({ prefix: 'ticket:' })
      for (const [key, value] of tickets) if (value.expires < Date.now()) await this.ctx.storage.delete(key)
      await this.ctx.storage.put(`ticket:${ticket}`, { identity, expires: Date.now() + 30_000 })
      return Response.json({ ticket })
    }
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || request.headers.get('Origin') !== this.env.WEB_ORIGIN) return new Response('Forbidden', { status: 403 })
    const key = `ticket:${url.searchParams.get('ticket')}`
    const ticket = await this.ctx.storage.transaction(async (tx) => {
      const value = await tx.get<{ identity: ChatIdentity; expires: number }>(key)
      await tx.delete(key)
      return value
    })
    if (!ticket || ticket.expires < Date.now()) return new Response('Expired ticket', { status: 401 })
    const db = createDatabase(this.env.DATABASE_URL)
    try {
      if (!await canChat(db, ticket.identity)) return new Response('Forbidden', { status: 403 })
    } finally { await db.$disconnect() }
    const pair = new WebSocketPair()
    this.ctx.acceptWebSocket(pair[1])
    pair[1].serializeAttachment({ identity: ticket.identity, window: Date.now(), count: 0 } satisfies Attachment)
    await scheduleRoomAlarm(this.ctx.storage, Date.now() + 30_000)
    this.send(pair[1], { type: 'ready' })
    return new Response(null, { status: 101, webSocket: pair[0] })
  }
  webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer) {
    const receivedAt = Date.now()
    const task = this.queue.then(() => this.handle(socket, raw, receivedAt))
    this.queue = task.catch(() => {})
    return task
  }
  private async handle(socket: WebSocket, raw: string | ArrayBuffer, receivedAt: number) {
    // A queued event can outlive its connection while earlier requests await I/O.
    if (socket.readyState !== WebSocket.OPEN) return
    const db = createDatabase(this.env.DATABASE_URL)
    let requestId: string | undefined
    try {
      const state = socket.deserializeAttachment() as Attachment
      if (!await canChat(db, state.identity)) { this.closeSocket(socket, 4003, 'Room access expired'); return }
      if (socket.readyState !== WebSocket.OPEN) return
      if (typeof raw !== 'string' || raw.length > 100_000) throw new Error('Invalid message size.')
      const input = JSON.parse(raw) as Record<string, unknown>
      if (!input || typeof input !== 'object') throw new Error('Invalid event.')
      requestId = typeof input.requestId === 'string' ? input.requestId.slice(0, 100) : undefined
      if (Date.now() - state.window > 10_000) { state.window = Date.now(); state.count = 0; state.readCount = 0 }
      // Automatic receipts must not spend the allowance for user actions.
      // Keep their own bound, including for clients connected before this update.
      const count = input.type === 'read' ? (state.readCount = (state.readCount ?? 0) + 1) : ++state.count
      if (count > 40) throw new Error('Too many events. Please wait a moment.')
      socket.serializeAttachment(state)
      if (input.type === 'agent.list') {
        const agents = await db.agent.findMany({ where: personalAgentScope(state.identity.organizationId, state.identity.userId), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { ...agentAppearanceSelect, role: true } })
        this.send(socket, { type: 'agent.list', agents })
      } else if (input.type === 'agent.history') {
        // Ignore all client-supplied owner/user IDs, including history requests.
        const jobs = await this.agentService.history(state.identity)
        this.send(socket, { type: 'agent.history', jobs })
      } else if (input.type === 'agent.invoke') {
        await this.agentService.invoke(state.identity, input, { receivedAt, canAskUser: true })
      } else if (input.type === 'agent.answer') {
        await this.agentService.answer(state.identity, input)
      } else if (input.type === 'agent.observed') {
        await this.agentService.observed(state.identity, input)
      } else if (input.type === 'agent.confirm') {
        if (typeof input.jobId !== 'string' || typeof input.confirmationId !== 'string' || typeof input.approved !== 'boolean') throw new Error('Invalid confirmation.')
        await this.agentService.confirm(state.identity, input.jobId, input.confirmationId, input.approved)
      } else if (input.type === 'agent.cancel') {
        if (typeof input.jobId !== 'string' || input.jobId.length > 100) throw new Error('Invalid job ID.')
        await this.agentService.cancel(state.identity, input.jobId)
      } else if (input.type === 'send') {
        const parsed = parseSend(input)
        const message = await saveChatMessage(db, state.identity, parsed)
        await this.broadcast(db, { type: 'message', message }, [state.identity.userId, parsed.recipientUserId])
        this.send(socket, { type: 'ack', requestId, message })
      } else if (input.type === 'typing') {
        if (typeof input.recipientUserId === 'string') await this.broadcast(db, { type: 'typing', userId: state.identity.userId, name: state.identity.name, expiresAt: Date.now() + 4000 }, [input.recipientUserId])
      } else if (input.type === 'history' || input.type === 'sync') {
        if (input.cursor !== undefined && (typeof input.cursor !== 'string' || input.cursor.length > 100)) throw new Error('Invalid cursor.')
        const direction = input.type === 'sync' && input.cursor ? 'after' : 'before'
        const page = await chatHistory(db, state.identity, input.cursor as string | undefined, direction)
        this.send(socket, { type: input.type, requestId, ...page })
        if (input.type === 'sync') {
          const { organizationId, roomId, userId } = state.identity
          const receipts = await db.roomMessage.groupBy({ by: ['recipientUserId'],
            where: { organizationId, roomId, authorUserId: userId, recipientUserId: { not: null }, recipientReadAt: { not: null } }, _max: { createdAt: true } })
          for (const receipt of receipts) this.send(socket, { type: 'read', userId: receipt.recipientUserId, readAt: receipt._max.createdAt?.toISOString() })
          await this.presence(db)
        }
      } else if (input.type === 'read') {
        if (typeof input.cursor !== 'string') return
        const { organizationId, roomId, userId } = state.identity
        const scope = { organizationId, roomId, recipientUserId: userId }
        const cursor = await db.roomMessage.findFirst({ where: { id: input.cursor, ...scope }, select: { createdAt: true } })
        if (!cursor) return
        const updated = await db.roomMessage.updateManyAndReturn({ where: { ...scope, createdAt: { lte: cursor.createdAt }, recipientReadAt: null },
          data: { recipientReadAt: new Date() }, select: { authorUserId: true, createdAt: true } })
        const latestByAuthor = new Map<string, Date>()
        for (const row of updated) {
          if (row.authorUserId && row.createdAt.getTime() > (latestByAuthor.get(row.authorUserId)?.getTime() ?? 0)) latestByAuthor.set(row.authorUserId, row.createdAt)
        }
        for (const [author, time] of latestByAuthor) await this.broadcast(db, { type: 'read', userId, readAt: time.toISOString() }, [author])
      } else if (input.type === 'ping') this.send(socket, { type: 'pong' })
      else throw new Error('Unknown chat event.')
    } catch (error) {
      if (error instanceof SkillOperationError) {
        console.error('[agent-request]', JSON.stringify({ roomId: (socket.deserializeAttachment() as Attachment).identity.roomId, runId: requestId,
          errorCode: error.code, stage: error.stage, retryable: error.retryable, ...errorDiagnostics(error) }))
        this.send(socket, { type: 'error', requestId, errorCode: error.code, error: agentErrorMessages[error.code] })
        return
      }
      const message = error instanceof Error && /^(Invalid|Enter|Too many|Unknown)/.test(error.message) ? error.message : 'Could not complete the chat request. Please retry.'
      const errorCode = message === 'Could not complete the chat request. Please retry.' ? 'INTERNAL_ERROR' : 'INVALID_REQUEST'
      console.error('[agent-request]', JSON.stringify({ runId: requestId, errorCode, ...errorDiagnostics(error) }))
      this.send(socket, { type: 'error', requestId, errorCode, error: message })
    } finally { await db.$disconnect() }
  }
  private async broadcast(db: Database, event: object, audience?: string[]) {
    const peers = this.ctx.getWebSockets().filter((peer) => peer.readyState === WebSocket.OPEN)
    await Promise.all(peers.map(async (peer) => {
      const { identity } = peer.deserializeAttachment() as Attachment
      if (audience && !audience.includes(identity.userId)) return
      if (!await canChat(db, identity)) { this.closeSocket(peer, 4003, 'Room access expired'); return }
      this.send(peer, event)
    }))
  }
  private async presence(db: Database) {
    const users = new Map<string, { id: string; name: string }>()
    for (const peer of this.ctx.getWebSockets()) {
      if (peer.readyState !== WebSocket.OPEN) continue
      const { identity } = peer.deserializeAttachment() as Attachment
      if (await canChat(db, identity) && peer.readyState === WebSocket.OPEN) users.set(identity.userId, { id: identity.userId, name: identity.name ?? 'Member' })
    }
    await this.broadcast(db, { type: 'presence', users: [...users.values()] })
  }
  async alarm() {
    this.agentService.wake()
    const db = createDatabase(this.env.DATABASE_URL)
    try {
      for (const socket of this.ctx.getWebSockets()) {
        if (socket.readyState !== WebSocket.OPEN) continue
        const { identity } = socket.deserializeAttachment() as Attachment
        if (!await canChat(db, identity)) this.closeSocket(socket, 4003, 'Room access expired')
      }
      await this.presence(db)
    } finally { await db.$disconnect() }
    if (this.ctx.getWebSockets().some((socket) => socket.readyState === WebSocket.OPEN)) await scheduleRoomAlarm(this.ctx.storage, Date.now() + 30_000)
  }
  async webSocketClose(socket: WebSocket, code: number) {
    this.closeSocket(socket, [1005, 1006, 1015].includes(code) ? 1000 : code)
    const db = createDatabase(this.env.DATABASE_URL)
    try { await this.presence(db) } finally { await db.$disconnect() }
  }
  webSocketError(socket: WebSocket) { this.closeSocket(socket, 1011, 'Reconnect') }
}
