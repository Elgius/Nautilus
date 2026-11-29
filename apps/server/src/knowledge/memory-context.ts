import type { HubSource, PrivateAgentJob } from '../../../../shared/room-chat'
import type { ModelMessage } from 'ai'
import type { KnowledgeIdentity } from './service'

export type MemoryCapture = { requested: boolean; messages: ModelMessage[] }
type ModelPart = Exclude<ModelMessage['content'], string>[number]
type MemoryPart = Extract<ModelPart, { type: 'text' | 'tool-result' }>
type MemoryContext = { role: string; content: string | MemoryPart[] }
export type MemoryTurn = KnowledgeIdentity & {
  turnId: string
  roomId?: string
  hubTurnId?: string
  hubClaimToken?: string
  documentIds?: string[]
  sources?: HubSource[]
  knowledgeReferences?: PrivateAgentJob['knowledgeReferences']
  completedAt: string
  prompt: string
  reply: string
  context: MemoryContext[] | string
}

const secret = /(?:\b(?:api[ _-]?key|access[ _-]?token|password|secret|authorization)\s*[:=]\s*\S+|\bBearer\s+[\w.+/-]+|\b(?:sk-|ghp_|github_pat_|AKIA)[\w-]{8,}|-----BEGIN [^-]+PRIVATE KEY-----)/i
export const containsMemorySecret = (value: string) => secret.test(value)

export function captureMemoryContext(messages: ModelMessage[]): MemoryContext[] | string {
  const context = messages.flatMap<MemoryContext>(({ role, content }) => {
    if (role === 'system') return []
    if (typeof content === 'string') return [{ role, content: containsMemorySecret(content) ? '[Sensitive text omitted]' : content }]
    const visible = content.filter((part): part is MemoryPart => part.type === 'text' ||
      part.type === 'tool-result' && part.toolName !== 'rememberTurn' && !part.output.type.startsWith('error'))
    return visible.length ? [{ role, content: visible.filter((part) => !containsMemorySecret(JSON.stringify(part))) }] : []
  })
  // Bound background storage and the extraction prompt for large tool reads.
  const serialized = JSON.stringify(context)
  return serialized.length <= 96_000 ? context : '[Earlier context omitted]\n' + serialized.slice(-96_000)
}
