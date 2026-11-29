import type { MemoryTurn } from './memory-context'

type Store = Pick<DurableObjectTransaction, 'get' | 'put' | 'list' | 'delete'>

export async function storeMemoryTurn(storage: Store, key: string, turn: MemoryTurn) {
  const payload = JSON.stringify(turn)
  const chunks = payload.match(/[\s\S]{1,20000}/g) ?? []
  await storage.put(Object.fromEntries(chunks.map((chunk, index) => [`${key}:${index}`, chunk])))
  await storage.put(key, chunks.length)
}

export async function readMemoryTurn(storage: Store, key: string) {
  const count = await storage.get<number>(key)
  if (!count) return null
  const keys = Array.from({ length: count }, (_, index) => `${key}:${index}`)
  const entries = await storage.get<string>(keys)
  if (entries.size !== count) throw new Error('Memory turn payload is incomplete.')
  return JSON.parse(keys.map((item) => entries.get(item)).join('')) as MemoryTurn
}

export async function deleteMemoryTurn(storage: Store, key: string) {
  const chunks = await storage.list({ prefix: key + ':' })
  await storage.delete([key, ...chunks.keys()])
}
