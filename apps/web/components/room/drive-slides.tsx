"use client"

import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { driveFetch } from '@/lib/drive-fetch'
import type { DriveFile } from '@/lib/google-picker'

type Slide = { objectId: string }
type Thumbnail = { url: string; expires: number }

function presentationUrl(file: DriveFile) {
  return 'https://slides.googleapis.com/v1/presentations/' + encodeURIComponent(file.googleId)
}

function Retry({ message, retry }: { message: string; retry(): void }) {
  return <div role="alert" className="flex flex-col items-center gap-3 p-6 text-center text-sm">
    {message}
    <Button size="sm" variant="outline" onClick={retry}>Try again</Button>
  </div>
}

export function DriveSlides({ file }: { file: DriveFile }) {
  const [attempt, setAttempt] = useState(0)
  return <Presentation key={file.googleId + ':' + attempt} file={file} retry={() => setAttempt(value => value + 1)} />
}

function Presentation({ file, retry }: { file: DriveFile; retry(): void }) {
  const [slides, setSlides] = useState<Slide[]>()
  const [error, setError] = useState('')
  const [index, setIndex] = useState(0)
  const cache = useRef(new Map<string, Thumbnail>())

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const response = await driveFetch(file, presentationUrl(file) + '?fields=slides(objectId)', signal)
      const data: { slides?: Slide[] } = await response.json()
      if (!signal.aborted) setSlides(data.slides ?? [])
    }
    load().catch(reason => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load this presentation.')
    })
    return () => controller.abort()
  }, [file])

  if (error) return <Retry message={error} retry={retry} />
  if (!slides) return <p role="status" className="p-5 text-sm">Loading presentation…</p>
  if (!slides.length) return <p role="status" className="p-5 text-sm">This presentation has no slides.</p>
  const slide = slides[index]
  const label = 'Slide ' + (index + 1) + ' of ' + slides.length
  return <section aria-label="Presentation preview" className="flex min-h-0 flex-1 flex-col overflow-auto"
    onKeyDown={event => {
      if (event.target instanceof HTMLSelectElement || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowLeft') setIndex(Math.max(0, index - 1))
      else if (event.key === 'ArrowRight') setIndex(Math.min(slides.length - 1, index + 1))
      else return
      event.preventDefault()
    }}>
    <div className="flex shrink-0 items-center justify-center gap-3 border-b px-3 py-2">
      <Button variant="outline" size="icon-sm" aria-label="Previous slide" disabled={index === 0} onClick={() => setIndex(index - 1)}><ChevronLeft /></Button>
      <label className="flex items-center gap-2 text-sm tabular-nums">
        Slide
        <select className="rounded-md border bg-background px-2 py-1" aria-label="Go to slide" value={index} onChange={event => setIndex(Number(event.target.value))}>
          {slides.map(({ objectId }, position) => <option key={objectId} value={position}>{position + 1}</option>)}
        </select>
        of {slides.length}
      </label>
      <Button variant="outline" size="icon-sm" aria-label="Next slide" disabled={index === slides.length - 1} onClick={() => setIndex(index + 1)}><ChevronRight /></Button>
    </div>
    <div className="flex min-h-40 flex-1 items-center justify-center bg-muted/30 p-3 sm:p-5">
      <SlideImage key={slide.objectId} file={file} id={slide.objectId} label={label} cache={cache} />
    </div>
  </section>
}

function SlideImage({ file, id, label, cache }: {
  file: DriveFile; id: string; label: string; cache: { current: Map<string, Thumbnail> }
}) {
  const [url, setUrl] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const cached = cache.current.get(id)
      if (cached && cached.expires > Date.now()) return cached.url
      const endpoint = presentationUrl(file) + '/pages/' + encodeURIComponent(id) + '/thumbnail?thumbnailProperties.thumbnailSize=LARGE'
      const response = await driveFetch(file, endpoint, signal)
      const { contentUrl } = await response.json()
      const image = new URL(contentUrl)
      if (image.protocol !== 'https:' || !image.hostname.endsWith('.googleusercontent.com')) {
        throw new Error('Google did not provide a valid slide image.')
      }
      // Google signs the URLs for about 30 minutes. Keep them only for this open presentation.
      if (!signal.aborted) cache.current.set(id, { url: image.href, expires: Date.now() + 25 * 60_000 })
      return image.href
    }
    load().then(src => { if (!signal.aborted) setUrl(src) }).catch(reason => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load this slide.')
    })
    return () => controller.abort()
  }, [file, id, cache, attempt])

  if (error) return <Retry message={error} retry={() => {
    cache.current.delete(id)
    setUrl('')
    setError('')
    setLoaded(false)
    setAttempt(value => value + 1)
  }} />
  return <>
    <span role="status" className={loaded ? 'sr-only' : 'text-sm text-muted-foreground'}>{loaded ? label : 'Loading ' + label.toLowerCase() + '…'}</span>
    {/* Keep the private, temporary URL out of the Next.js image optimization service. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {url && <img alt={label} src={url} referrerPolicy="no-referrer" className="max-h-full max-w-full object-contain shadow-sm" hidden={!loaded}
      onLoad={() => setLoaded(true)} onError={() => setError('Unable to display this slide. The image link may have expired.')} />}
  </>
}
