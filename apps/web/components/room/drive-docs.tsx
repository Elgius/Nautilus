'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { driveFetch } from '@/lib/drive-fetch'
import type { DriveFile } from '@/lib/google-picker'
import { DocsContent, documentTabs, type DocsResponse, type DocsTab } from './drive-docs-content'

type Preview = { tabs: DocsTab[] } | { text: string } | { error: string }

async function loadDocument(file: DriveFile, signal: AbortSignal): Promise<Preview> {
  const id = encodeURIComponent(file.googleId)
  try {
    const response = await driveFetch(file, 'https://docs.googleapis.com/v1/documents/' + id + '?includeTabsContent=true', signal)
    const tabs = documentTabs(await response.json() as DocsResponse)
    if (tabs.length) return { tabs }
  } catch {
    signal.throwIfAborted()
  }
  // Preserve the previous plain-text preview when the Docs API isn't available.
  const response = await driveFetch(file, 'https://www.googleapis.com/drive/v3/files/' + id + '/export?mimeType=text%2Fplain', signal)
  return { text: await response.text() }
}

export function DriveDocs({ file }: { file: DriveFile }) {
  const [preview, setPreview] = useState<Preview>()
  const [active, setActive] = useState(0)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    loadDocument(file, signal).then(result => {
      if (!signal.aborted) setPreview(result)
    }).catch(error => {
      if (!signal.aborted) setPreview({ error: error instanceof Error ? error.message : 'Could not open the document.' })
    })
    return () => controller.abort()
  }, [file, attempt])

  if (!preview) return <p role="status" className="p-5 text-sm text-muted-foreground">Loading Google Doc…</p>
  if ('error' in preview) return <div className="flex items-center gap-3 p-5 text-sm">
    <p role="alert">{preview.error}</p>
    <Button size="sm" variant="outline" onClick={() => { setPreview(undefined); setAttempt(n => n + 1) }}>Retry</Button>
  </div>
  const tabs = 'tabs' in preview ? preview.tabs : []
  const tab = tabs[active] ?? tabs[0]
  return <div className="flex min-h-0 flex-1 flex-col">
    {tabs.length > 1 && <nav aria-label="Document tabs" className="flex shrink-0 gap-1 overflow-x-auto border-b px-3 py-2">
      {tabs.map((item, index) => <Button key={item.tabId || index} variant={active === index ? 'secondary' : 'ghost'}
        size="sm" aria-pressed={active === index} onClick={() => setActive(index)}>{item.title || 'Tab ' + (index + 1)}</Button>)}
    </nav>}
    {'text' in preview && <p className="px-4 py-2 text-xs text-muted-foreground">Rich preview unavailable. Showing plain text.</p>}
    <div key={active} className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3 sm:p-6">
      <article className="mx-auto min-h-full max-w-[816px] border bg-white p-[clamp(1.25rem,7%,5rem)] text-[11pt] leading-relaxed whitespace-pre-wrap text-black shadow-sm [overflow-wrap:anywhere]">
        {'text' in preview ? preview.text || 'This document is empty.' : <DocsContent tab={tab} />}
      </article>
    </div>
  </div>
}
