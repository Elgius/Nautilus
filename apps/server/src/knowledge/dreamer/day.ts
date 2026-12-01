export function isTimeZone(value: string) {
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true }
  catch { return false }
}

const dayMs = 86_400_000

export function dreamerDay(at: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, calendar: 'gregory', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit' })
  const localDate = (value: Date | number) => {
    const parts = formatter.formatToParts(value)
    return ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type)?.value).join('-')
  }
  const date = localDate(at)
  const midnight = Date.parse(date + 'T00:00:00Z')
  const boundary = (target: string, approximate: number) => {
    let low = approximate - dayMs
    let high = approximate + dayMs
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (localDate(mid) < target) low = mid + 1
      else high = mid
    }
    return new Date(low)
  }
  const tomorrow = new Date(midnight + dayMs).toISOString().slice(0, 10)
  return { date, start: boundary(date, midnight), end: boundary(tomorrow, midnight + dayMs) }
}
