"use client";

import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { driveRequest, pickDriveFile, type DriveFile } from '@/lib/google-picker'

type RoomProps = { onPick(file: DriveFile): void; onDisconnect(connectionId: string): void }

type Connection = { id: string; displayName: string | null; email: string | null }
const accountName = (account: Connection) => account.email || account.displayName || 'Google account ' + account.id.slice(0, 6)

export function GoogleDrive({ room }: { room?: RoomProps }) {
  const [accounts, setAccounts] = useState<Connection[]>()
  const [choosing, setChoosing] = useState(false)
  const revision = useRef(0)
  const picking = useRef<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const roomRef = useRef(room)
  useEffect(() => { roomRef.current = room }, [room])

  const refresh = useCallback(() => {
    const request = ++revision.current
    return driveRequest<{ connections: Connection[] }>('connections').then(({ connections }) => {
      if (request === revision.current) setAccounts(connections)
    }).catch(() => {
      if (request === revision.current) setError('Unable to check your Drive connections.')
    })
  }, [])

  useEffect(() => {
    const channel = new BroadcastChannel('nautilus-drive')
    void refresh()
    channel.onmessage = ({ data }) => {
      if (data?.disconnected) {
        if (picking.current === data.disconnected) active.current?.abort()
        roomRef.current?.onDisconnect(data.disconnected)
        void refresh()
      } else if (data === 'connected') {
        setError('')
        void refresh()
      } else if (data === 'cancelled') setError('Google Drive connection cancelled.')
    }
    return () => { channel.close(); active.current?.abort() }
  }, [refresh])

  async function handleClick(account?: Connection) {
    setChoosing(false)
    picking.current = account?.id
    setBusy(true)
    setError('')
    const controller = new AbortController()
    active.current = controller
    try {
      if (!account) {
        const popup = window.open('about:blank', '_blank', 'popup,width=520,height=700')
        if (!popup) throw new Error('Allow pop-ups for Nautilus to connect Google Drive.')
        try {
          popup.opener = null
          const { url } = await driveRequest<{ url: string }>('connect', 'POST')
          popup.location.replace(url)
        } catch (error) { popup.close(); throw error }
      } else if (room) {
        const file = await pickDriveFile(account.id, controller.signal)
        if (file && !controller.signal.aborted) room.onPick(file)
      } else {
        const { revoked } = await driveRequest<{ revoked: boolean }>('connections/' + encodeURIComponent(account.id), 'DELETE')
        revision.current++
        setAccounts(previous => previous?.filter(entry => entry.id !== account.id))
        const channel = new BroadcastChannel('nautilus-drive')
        channel.postMessage({ disconnected: account.id })
        channel.close()
        if (!revoked) setError('Disconnected locally. Remove Nautilus access in your Google Account too.')
      }
    } catch (error) {
      if (account) void refresh()
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Google Drive is unavailable.')
    } finally { setBusy(false) }
  }

  const label = accounts?.length ? (room ? 'Choose from Google Drive' : 'Connect another account') : 'Connect Google Drive'
  const button = <Button type="button" size="sm" variant={room ? 'ghost' : 'outline'} disabled={busy || (!accounts && !error)}
    title={label} aria-label={label} onClick={() => {
      if (!accounts) { setError(''); void refresh() }
      else if (room && accounts.length > 1) setChoosing(true)
      else void handleClick(room ? accounts[0] : undefined)
    }}>
    <Cloud size={15} />{room ? <span className="room-nav-button-label">Drive</span> : label}
  </Button>
  if (room) return <>{button}
    <Dialog open={choosing} onOpenChange={setChoosing}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Choose a Google account</DialogTitle>
          <DialogDescription>Only you can see files you open from Drive.</DialogDescription>
        </DialogHeader>
        <div className="grid max-h-72 gap-1 overflow-auto">
          {accounts?.map(account => <Button type="button" key={account.id} variant="ghost"
            className="min-w-0 justify-start" onClick={() => handleClick(account)}>
            <Cloud size={16} /><span className="truncate">{accountName(account)}</span>
          </Button>)}
        </div>
        <Button type="button" variant="outline" onClick={() => handleClick()}>Connect another account</Button>
      </DialogContent>
    </Dialog>
    {error && <button type="button" role="alert" className="fixed bottom-4 left-4 z-50 max-w-xs rounded-lg border bg-background p-3 text-sm shadow" onClick={() => setError('')}>{error} ×</button>}
  </>
  return <section className="settings-panel drive-settings">
    <div>
      <h2>Google Drive</h2>
      <p>Only you can see the files you choose from your personal accounts in a room.</p>
    </div>
    {button}
    {accounts?.map(account => <div key={account.id} className="drive-account">
      <div className="min-w-0 text-sm">
        {account.displayName && account.email && <div className="truncate font-medium">{account.displayName}</div>}
        <div className="break-all">{accountName(account)}</div>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={busy}
        aria-label={'Disconnect ' + accountName(account)} onClick={() => handleClick(account)}>Disconnect</Button>
    </div>)}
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
