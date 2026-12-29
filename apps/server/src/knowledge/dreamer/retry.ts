const minutes = [1, 5, 15, 30, 60, 180, 360, 720]
export function classify(error: unknown, now = Date.now()) {
  const e = error as
    { status?: number; statusCode?: number; name?: string; code?: string; responseHeaders?: Record<string, string> } | undefined
  const status = e?.statusCode ?? e?.status
  const header = e?.responseHeaders?.['retry-after']
  const retryAt = header ? (Number.isFinite(Number(header)) ? now + Number(header) * 1000 : Date.parse(header)) : 0
  if (status === 429) return { category: 'rate_limit', retryAt: Number.isFinite(retryAt) ? retryAt : 0 }
  if (status === 401 || status === 403 || status === 404 || e?.name === 'ConfigurationError') return { category: 'configuration' }
  if (status === 408 || /Timeout|Abort/.test(e?.name ?? '')) return { category: 'timeout' }
  if (/IncompleteOutput|NoObject|NoOutput|JSONParse|TypeValidation/.test(e?.name ?? '')) return { category: 'invalid_output' }
  if (e?.name === 'RevisionConflict') return { category: 'revision_conflict' }
  if (/Prisma/.test(e?.name ?? '') || /^P\d+/.test(e?.code ?? '')) return { category: 'database' }
  return { category: status ? 'provider' : 'unexpected' }
}

export function retryPlan(failures: number, error: ReturnType<typeof classify>, now = Date.now()) {
  const delay = minutes[failures]
  const terminal = !delay || error.category === 'configuration'
  return {
    state: terminal ? 'needs_attention' : 'retry',
    lastError: error.category,
    failures: failures + 1,
    leaseId: null,
    nextAt: new Date(Math.max(now + (delay ?? 0) * 60_000, error.retryAt ?? 0)),
  }
}

export function batchSize(failures: number) {
  return Math.max(1, 12 >> Math.min(failures, 4))
}
