import type { Bindings } from '../../env'
import type { KnowledgeIdentity } from '../service'
import type { PresenceSignal } from './presence'

export type DreamerTurn = KnowledgeIdentity & { roomId: string | null; turnId: string }
export const turnKey = (turn: DreamerTurn) => JSON.stringify([turn.roomId, turn.turnId])

async function send(env: Bindings, userId: string, path: string, body: unknown) {
  const namespace = env.DREAMER
  if (!namespace) return
  const response = await namespace.get(namespace.idFromName(userId)).fetch(new Request(`https://dreamer.internal/${path}`, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  }))
  await response.body?.cancel()
  if (!response.ok) throw new Error('Dreamer did not accept the event.')
}

export async function queueDreamerTurn(env: Bindings, turn: DreamerTurn) {
  const queue = () => wakeDreamer(env, turn.userId)
  try { await queue() }
  catch { await queue() }
}

export function sendDreamerPresence(env: Bindings, userId: string, signal: PresenceSignal) {
  return send(env, userId, 'presence', { userId, ...signal })
}

export async function wakeDreamer(env: Bindings, userId: string) {
  await send(env, userId, 'turn', { userId })
}
