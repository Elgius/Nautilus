"use client";

import { useEffect, useRef, useState } from 'react'
import { Cloud, ExternalLink } from 'lucide-react'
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

export function DrivePreview({ file }: { file: DriveFile }) {
  return <section id={'file-panel-' + file.id} role="tabpanel" aria-labelledby={'file-tab-' + file.id} className="min-h-0 flex-1 overflow-auto p-6">
    <div className="mx-auto max-w-3xl">
      <p className="text-xs text-muted-foreground">Google Drive · Only you · Read-only</p>
      <h2 className="my-2 text-lg font-semibold break-words">{file.title}</h2>
      <a className="inline-flex items-center gap-1 text-sm underline" href={file.url} target="_blank" rel="noopener noreferrer">Open in Google Drive <ExternalLink size={14} /></a>
      <div className="mt-5 border-t pt-5 text-sm leading-6 whitespace-pre-wrap break-words">{file.text === undefined ? 'Preview unavailable. Open the original in Google Drive.' : file.text || 'This document is empty.'}</div>
    </div>
  </section>
}
