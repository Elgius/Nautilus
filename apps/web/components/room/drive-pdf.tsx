'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react'
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import { Button } from '@/components/ui/button'
import { driveFetch } from '@/lib/drive-fetch'
import type { DriveFile } from '@/lib/google-picker'

GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

// Bound both the download and each canvas. A small PDF can describe an enormous page.
const maxBytes = 64 * 1024 * 1024
async function loadPdf(file: DriveFile, signal: AbortSignal) {
  const response = await driveFetch(file, 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(file.googleId) + '?alt=media&supportsAllDrives=true', signal)
  const tooLarge = 'This PDF exceeds the 64 MiB preview limit. Open it in Google Drive.'
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error(tooLarge)
  }
  if (!response.body) throw new Error('Google returned an empty file.')
  let bytes = 0
  const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) throw new Error(tooLarge)
      controller.enqueue(chunk)
    },
  }))
  return new Response(stream).arrayBuffer()
}

function PdfPage({ pdf, page, zoom }: { pdf: PDFDocumentProxy; page: number; zoom: number }) {
  const area = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(0)
  const [status, setStatus] = useState('Rendering page…')
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!width) return
    let active = true
    let task: RenderTask | undefined
    const target = canvas.current!
    async function draw() {
      const current = await pdf.getPage(page)
      if (!active) return
      const natural = current.getViewport({ scale: 1 })
      const desiredWidth = Math.min(width, 1024) * zoom / 100
      const scale = Math.min(desiredWidth / natural.width * window.devicePixelRatio,
        8192 / Math.max(natural.width, natural.height), Math.sqrt(12_000_000 / (natural.width * natural.height)))
      const viewport = current.getViewport({ scale })
      target.width = Math.ceil(viewport.width)
      target.height = Math.ceil(viewport.height)
      target.style.width = desiredWidth + 'px'
      task = current.render({ canvas: target, viewport })
      await task.promise
      if (active) setStatus('')
    }
    void draw().catch(() => { if (active) setStatus('This page could not be rendered. Open the original in Google Drive.') })
    return () => { active = false; task?.cancel() }
  }, [pdf, page, width, zoom])
  return <div ref={area} className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3">
    {status && <p role="status" className="text-center text-sm">{status}</p>}
    <canvas ref={canvas} className="mx-auto block max-w-none bg-white shadow-sm" hidden={!!status} aria-label={'PDF page ' + page} role="img" />
  </div>
}

export function DrivePdf({ file }: { file: DriveFile }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(100)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let task: ReturnType<typeof getDocument> | undefined
    async function open() {
      const data = await loadPdf(file, controller.signal)
      controller.signal.throwIfAborted()
      task = getDocument({ data, disableWorkerRendering: true })
      const result = await task.promise
      if (!controller.signal.aborted) setPdf(result)
    }
    void open().catch(reason => {
      if (!controller.signal.aborted) setError(reason?.name === 'PasswordException'
        ? 'This PDF requires a password. Open it in Google Drive.'
        : !task && reason instanceof Error ? reason.message : 'Unable to preview this PDF. Open it in Google Drive.')
    })
    return () => { controller.abort(); void task?.destroy() }
  }, [file])
  if (error) return <p className="p-5 text-sm" role="alert">{error}</p>
  if (!pdf) return <p className="p-5 text-sm" role="status">Loading PDF…</p>
  return <>
    <div className="flex flex-wrap items-center justify-center gap-2 border-b py-1 text-xs tabular-nums">
      <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
      <span aria-live="polite">Page {page} of {pdf.numPages}</span>
      <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={page === pdf.numPages} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Zoom out" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}><ZoomOut /></Button>
      <Button variant="ghost" size="sm" title="Fit to width" aria-label="Fit to width" onClick={() => setZoom(100)}>{zoom}%</Button>
      <Button variant="ghost" size="icon-sm" aria-label="Zoom in" disabled={zoom >= 300} onClick={() => setZoom(zoom + 25)}><ZoomIn /></Button>
    </div>
    <PdfPage key={page} pdf={pdf} page={page} zoom={zoom} />
  </>
}
