import { recoverDreamer } from './knowledge/dreamer/recovery'
import { googleDrive } from './google-drive'
import { agentHub } from './agent-hub/routes'
import { personalAgentScope } from './personal-agents'
import { agentActivity } from './agent-activity'
import { runScheduler } from './scheduler'
import { sendDreamerPresence } from './knowledge/dreamer/events'
import { presenceInput } from './knowledge/dreamer/presence'
export { Dreamer } from './knowledge/dreamer/worker'
export { KnowledgeWorker } from './knowledge/worker'
import { knowledgeRoutes } from './knowledge/routes'
export { RoomChat } from './room-chat'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { createMiddleware } from 'hono/factory'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { agentSelect, agentProfileData, parseAgentProfile } from './agents'
import { hubHistory } from './hub-history'
import { agentChat } from './agent-chat'
import { agentCreator } from './agent-creator-route'
import { avatarGeneration } from './avatar-generation-route'
import { rooms } from './rooms'
import { documentLibrary } from './document-library'
import { createAuth, type Auth } from './auth'
import { createDatabase, type Database } from './db'
import { isLocalDevelopment, validateBindings, type Bindings } from './env'
import { handleApiError } from './api-error'

export type AppEnv = {
  Bindings: Bindings
  Variables: {
    organizationId: string
    db: Database
    auth: Auth
    session: Auth['$Infer']['Session']
  }
}

const app = new Hono<AppEnv>()
app.get('/', (c) => c.json({ name: 'Nautilus API', status: 'ok' }))
app.get('/health', (c) => c.json({ status: 'ok' }))

// Ticket authentication is performed by the room coordinator on upgrade.
// Keep upgrades outside HTTP response-mutating middleware; the coordinator
// validates origin, ticket, live session, and room membership.
app.get('/api/room-sockets/:organizationId/:roomId', (c) => {
  if (!c.env.ROOM_CHAT) throw new HTTPException(503, { message: 'Room chat is not configured.' })
  const name = JSON.stringify([c.req.param('organizationId'), c.req.param('roomId')])
  return c.env.ROOM_CHAT.get(c.env.ROOM_CHAT.idFromName(name)).fetch(c.req.raw)
})

app.use('/api/*', cors({
  origin: (origin, c) => origin === c.env.WEB_ORIGIN ? origin : undefined,
  credentials: true,
  allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'X-Invitation-Id', 'X-Hub-User'],
}))

app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store')
  validateBindings(c.env)
  const db = createDatabase(c.env.DATABASE_URL)
  c.set('db', db)
  c.set('auth', createAuth(c.env, db))
  try {
    await next()
  } finally {
    // Worker sockets belong to the request that uses them.
    await db.$disconnect()
  }
})

app.on(['GET', 'POST'], '/api/auth/*', (c) => c.get('auth').handler(c.req.raw))

const waitlistInput = z.object({ email: z.string().trim().max(254).toLowerCase().pipe(z.email()) })

app.post('/api/waitlist', bodyLimit({ maxSize: 1024 }), async (c) => {
  if (c.req.header('Origin') !== c.env.WEB_ORIGIN) throw new HTTPException(403)
  const input = waitlistInput.safeParse(await c.req.json().catch(() => null))
  if (!input.success) throw new HTTPException(400, { message: 'Enter a valid email address.' })

  await c.get('db').waitlistEntry.createMany({ data: [input.data], skipDuplicates: true })
  return c.body(null, 204)
})

const authenticated = createMiddleware<AppEnv>(async (c, next) => {
  const session = await c.get('auth').api.getSession({ headers: c.req.raw.headers })
  if (!session) throw new HTTPException(401, { message: 'Sign in required.' })
  c.set('session', session)
  await next()
})

app.use('/api/google/*', authenticated)
app.route('/api/google', googleDrive)

const platformAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const user = await c.get('db').user.findUnique({
    where: { id: c.get('session').user.id }, select: { platformRole: true },
  })
  if (user?.platformRole !== 'admin') throw new HTTPException(403, { message: 'Platform administrator access required.' })
  await next()
})

app.post('/api/dreamer/presence', authenticated, bodyLimit({ maxSize: 1024 }), async (c) => {
  if (c.req.header('Origin') !== c.env.WEB_ORIGIN) throw new HTTPException(403)
  const input = presenceInput.safeParse(await c.req.json().catch(() => null))
  if (!input.success) throw new HTTPException(400, { message: 'Invalid presence event.' })
  await sendDreamerPresence(c.env, c.get('session').user.id, input.data)
  return c.body(null, 204)
})

app.get('/api/me', authenticated, async (c) => {
  const { user, session } = c.get('session')
  const memberships = await c.get('db').member.findMany({
    where: { userId: user.id },
    select: { organizationId: true, role: true, organization: { select: { id: true, name: true, slug: true } } },
    orderBy: { createdAt: 'asc' },
  })
  const activeOrganization = memberships.find((member) => member.organizationId === session.activeOrganizationId)?.organization ?? null
  return c.json({ user, memberships, activeOrganization, needsOrganizationSelection: memberships.length > 1 && !activeOrganization })
})

// All organisation-scoped business routes must check live membership.
// Platform administrator status alone never grants access to tenant data.
app.get('/api/organizations/:organizationId', authenticated, async (c) => {
  const membership = await c.get('db').member.findUnique({
    where: { organizationId_userId: {
      organizationId: c.req.param('organizationId'), userId: c.get('session').user.id,
    } },
    select: { role: true, organization: { select: { id: true, name: true, slug: true, logo: true } } },
  })
  if (!membership) throw new HTTPException(404, { message: 'Organisation not found.' })
  return c.json(membership)
})

const agentPath = '/api/organizations/:organizationId/agents'
app.use(`${agentPath}/*`, bodyLimit({ maxSize: 3 * 1024 * 1024 }))
app.use(agentPath, bodyLimit({ maxSize: 3 * 1024 * 1024 }))

const organizationMember = createMiddleware<AppEnv>(async (c, next) => {
  const organizationId = c.req.param('organizationId')!
  const membership = await c.get('db').member.findUnique({
    where: { organizationId_userId: { organizationId, userId: c.get('session').user.id } },
    select: { id: true },
  })
  if (!membership) throw new HTTPException(404, { message: 'Organisation not found.' })
  if (c.req.method !== 'GET' && c.req.header('Origin') !== c.env.WEB_ORIGIN) {
    throw new HTTPException(403, { message: 'Invalid request origin.' })
  }
  c.set('organizationId', organizationId)
  await next()
})

const activityPath = '/api/organizations/:organizationId/activity'
app.use(`${activityPath}/*`, authenticated, organizationMember)
app.route(activityPath, agentActivity)

const documentLibraryPath = '/api/organizations/:organizationId/documents'
app.use(documentLibraryPath, authenticated, organizationMember)
app.route(documentLibraryPath, documentLibrary)

const knowledgePath = '/api/organizations/:organizationId/knowledge'
app.use(`${knowledgePath}/*`, authenticated, organizationMember)
app.route(knowledgePath, knowledgeRoutes)

const hubPath = '/api/organizations/:organizationId/agent-hub'
app.use(`${hubPath}/*`, authenticated, organizationMember)
app.route(hubPath, agentHub)

const creatorPath = '/api/organizations/:organizationId/agent_creator_agent'
app.use(creatorPath, authenticated, organizationMember)
app.route(creatorPath, agentCreator)

const avatarPreviewPath = '/api/organizations/:organizationId/avatar-preview'
app.use(avatarPreviewPath, authenticated, organizationMember)
app.route(avatarPreviewPath, avatarGeneration)

app.get(agentPath, authenticated, organizationMember, async (c) => {
  const agents = await c.get('db').agent.findMany({
    where: personalAgentScope(c.get('organizationId'), c.get('session').user.id),
    select: agentSelect,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return c.json({ agents })
})

app.post(agentPath, authenticated, organizationMember, async (c) => {
  const input: unknown = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: 'Enter a valid agent profile.' })
  })
  const data = agentProfileData(parseAgentProfile(input))
  const agent = await c.get('db').agent.create({
    data: { ...data, ...personalAgentScope(c.get('organizationId'), c.get('session').user.id) }, select: agentSelect,
  })
  return c.json({ agent }, 201)
})

app.patch(`${agentPath}/:agentId`, authenticated, organizationMember, async (c) => {
  const where = { id: c.req.param('agentId'), ...personalAgentScope(c.get('organizationId'), c.get('session').user.id) }
  const input: unknown = await c.req.json().catch(() => {
    throw new HTTPException(400, { message: 'Enter a valid agent profile.' })
  })
  const data = agentProfileData(parseAgentProfile(input))
  // The tenant predicate stays in the mutation, not only in a preceding lookup.
  const agent = await c.get('db').agent.update({ where, data, select: agentSelect })
  return c.json({ agent })
})

app.use(`${agentPath}/:agentId/chat`, authenticated, organizationMember)
app.route(agentPath, agentChat)

const historyPath = '/api/organizations/:organizationId/agent-hub-history'
app.use(`${historyPath}/*`, authenticated, organizationMember)
app.route(historyPath, hubHistory)

const roomPath = '/api/organizations/:organizationId/rooms'
app.use(`${roomPath}/*`, authenticated, organizationMember)
app.route(roomPath, rooms)

app.get('/api/admin/organizations', authenticated, platformAdmin, async (c) => {
  const organizations = await c.get('db').organization.findMany({
    select: { id: true, name: true, slug: true, createdAt: true },
    orderBy: { createdAt: 'desc' }, take: 100,
  })
  return c.json({ organizations })
})

app.get('/api/admin/email-outbox', authenticated, platformAdmin, async (c) => {
  if (c.env.EMAIL_DELIVERY_MODE !== 'outbox' || !isLocalDevelopment(c.env)) throw new HTTPException(404)
  const messages = await c.get('db').emailMessage.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })
  return c.json({ messages })
})

app.onError(handleApiError)

// Preserve the Hono instance for existing local consumers and tests.
export default Object.assign(app, {
  scheduled(_controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduler(env))
    if (Math.floor(_controller.scheduledTime / 60_000) % 5 === 0) ctx.waitUntil(recoverDreamer(env))
  },
})
