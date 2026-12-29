import { expect, test } from 'bun:test'
import { reviewAt, defaults } from '../src/knowledge/dreamer/presence'
import { classify, retryPlan, batchSize } from '../src/knowledge/dreamer/retry'
import { section } from '../src/knowledge/dreamer/review'
import { controlInput } from '../src/knowledge/dreamer/dashboard'

test('visible idle tabs, hidden tabs, lost leases and active second devices', () => {
  const now = 4_000_000
  const first = { expires: now + 75_000, interaction: now - 16 * 60_000 }
  const row = { generation: 1, offlineSince: new Date(now - 1000), tabs: { first } }
  expect(reviewAt(row)).toBeLessThan(now)
  const second = { interaction: now, expires: now + 75_000 }
  expect(reviewAt({ ...row, tabs: { first, second } })).toBe(now + 375_000)
  expect(reviewAt({ ...row, tabs: { second: { ...second, expires: now, hidden: true } } })).toBe(now + 900_000)
  expect(reviewAt(row, { ...defaults, idleMinutes: 17 })).toBe(now + 60_000)
})

test('retry policy respects provider hints, shrinks work and retains exhausted jobs', () => {
  expect(classify({ name: 'AI_NoObjectGeneratedError' }).category).toBe('invalid_output')
  expect(classify({ name: 'TimeoutError' }).category).toBe('timeout')
  expect(classify({ code: 'P2028' }).category).toBe('database')
  const limit = classify({ statusCode: 429, responseHeaders: { 'retry-after': '600' } }, 0)
  expect(retryPlan(0, limit, 0).nextAt.getTime()).toBe(600_000)
  expect(retryPlan(0, classify({ statusCode: 401 })).state).toBe('needs_attention')
  expect([0, 1, 2, 3, 4].map(batchSize)).toEqual([12, 6, 3, 1, 1])
  const failure = { category: 'provider' }
  expect(Array.from({ length: 8 }, (_, i) => retryPlan(i, failure, 0).nextAt.getTime() / 60000)).toEqual([
    1, 5, 15, 30, 60, 180, 360, 720,
  ])
  expect(retryPlan(8, failure).state).toBe('needs_attention')
})

test('long inputs preserve quotes at a section boundary and controls reject foreign scope', () => {
  const quote = 'Use plain text for all reports.'
  const text = 'x'.repeat(1990) + quote
  const first = section(text, 0, 2000)
  expect(section(text, first.next, 2000)).toEqual({ text: 'x'.repeat(490) + quote, next: 0 })
  expect(controlInput.safeParse({ action: 'now', userId: 'other' }).success).toBe(false)
  expect(controlInput.safeParse({ action: 'settings', ...defaults, idleMinutes: -1 }).success).toBe(false)
})
