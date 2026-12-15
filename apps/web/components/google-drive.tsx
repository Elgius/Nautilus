"use client";

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { driveRequest, pickDriveFile, type DriveFile } from '@/lib/google-picker'

type RoomProps = { onPick(file: DriveFile): void; onDisconnect(): void }

export function GoogleDrive({ room }: { room?: RoomProps }) {
  const [connected, setConnected] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const roomRef = useRef(room)
  useEffect(() => { roomRef.current = room }, [room])

  useEffect(() => {
    const channel = new BroadcastChannel('nautilus-drive')
    let valid = true
    const status = () => driveRequest<{ connected: boolean }>('status').then(data => {
      if (valid) setConnected(data.connected)
    }).catch(() => { if (valid) setError('Unable to check your Drive connection.') })
    void status()
    channel.onmessage = ({ data }) => {
      if (data === 'disconnected') {
        active.current?.abort()
        roomRef.current?.onDisconnect()
        setConnected(false)
      } else if (data === 'connected') {
        setError('')
        void status()
      } else if (data === 'cancelled') setError('Google Drive connection cancelled.')
    }
    return () => { valid = false; channel.close(); active.current?.abort() }
  }, [])

  async function handleClick() {
    setBusy(true)
    setError('')
    const controller = new AbortController()
    active.current = controller
    try {
      if (!connected) {
        const popup = window.open('about:blank', '_blank', 'popup,width=520,height=700')
        if (!popup) throw new Error('Allow pop-ups for Nautilus to connect Google Drive.')
        try {
          popup.opener = null
          const { url } = await driveRequest<{ url: string }>('connect', 'POST')
          popup.location.replace(url)
        } catch (error) { popup.close(); throw error }
      } else if (room) {
        const file = await pickDriveFile(controller.signal)
        if (controller.signal.aborted) return
        if (file === null) {
          setConnected(false)
          room.onDisconnect()
          setError('Drive access expired. Connect again.')
        } else if (file) room.onPick(file)
      } else {
        const { revoked } = await driveRequest<{ revoked: boolean }>('connection', 'DELETE')
        setConnected(false)
        const channel = new BroadcastChannel('nautilus-drive')
        channel.postMessage('disconnected')
        channel.close()
        if (!revoked) setError('Disconnected locally. Remove Nautilus access in your Google Account too.')
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Google Drive is unavailable.')
    } finally { setBusy(false) }
  }

  const label = connected ? (room ? 'Choose from Google Drive' : 'Disconnect Google Drive') : 'Connect Google Drive'
  const button = <Button type="button" size="sm" variant={room ? 'ghost' : 'outline'} disabled={busy || (connected === undefined && !error)}
    title={label} aria-label={label} onClick={handleClick}>
    <Cloud size={15} />{room ? <span className="room-nav-button-label">Drive</span> : label}
  </Button>
  if (room) return <>{button}{error && <button type="button" role="alert" className="fixed bottom-4 left-4 z-50 max-w-xs rounded-lg border bg-background p-3 text-sm shadow" onClick={() => setError('')}>{error} ×</button>}</>
  return <section className="settings-panel drive-settings">
    <div>
      <h2>Google Drive</h2>
      <p>{connected && 'Connected to your personal Nautilus account. '}Only you can see the files you choose from Drive in a room.</p>
    </div>
    {button}
    {error && <p role="alert">{error}</p>}
  </section>
}

const loading = () => <p className="p-5 text-sm text-muted-foreground" role="status">Loading preview…</p>
const Docs = dynamic(() => import('./room/drive-docs').then(module => module.DriveDocs), { ssr: false, loading })
const Sheets = dynamic(() => import('./room/drive-sheets').then(module => module.DriveSheets), { ssr: false, loading })
const Slides = dynamic(() => import('./room/drive-slides').then(module => module.DriveSlides), { ssr: false, loading })
const Pdf = dynamic(() => import('./room/drive-pdf').then(module => module.DrivePdf), { ssr: false, loading })

function previewFor(file: DriveFile) {
  switch (file.mimeType) {
    case 'application/vnd.google-apps.document': return <Docs file={file} />
    case 'application/vnd.google-apps.spreadsheet': return <Sheets file={file} />
    case 'application/vnd.google-apps.presentation': return <Slides file={file} />
    case 'application/pdf': return <Pdf file={file} />
    default: return null
  }
}

export function DrivePreview({ file }: { file: DriveFile }) {
  const [revision, setRevision] = useState(0)
  const preview = previewFor(file)
  return <section id={'file-panel-' + file.id} role="tabpanel" aria-labelledby={'file-tab-' + file.id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b px-4 py-3">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-xs text-muted-foreground">Google Drive · Only you · Read-only</p>
        <h2 className="truncate text-sm font-semibold" title={file.title}>{file.title}</h2>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <a className="inline-flex items-center gap-1 hover:underline" href={file.url} target="_blank" rel="noopener noreferrer">Open in Google Drive <ExternalLink size={13} /></a>
        {file.editor && <a className="inline-flex items-center gap-1 hover:underline" href={file.editor.url} target="_blank" rel="noopener noreferrer">Open in Google {file.editor.name} <ExternalLink size={13} /></a>}
        {preview && <Button variant="ghost" size="icon-sm" aria-label="Refresh preview" title="Refresh preview" onClick={() => setRevision(n => n + 1)}><RefreshCw size={14} /></Button>}
      </div>
    </header>
    <div key={file.id + ':' + revision} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {preview ?? <p className="p-5 text-sm">Preview unavailable. Open the original in Google Drive.</p>}
    </div>
  </section>
}
