import { authorizeSelection, connectionPath, previewGrant, type DriveFile } from './google-picker'

type Preview = { action: 'document' | 'text' | 'pdf' | 'slides' }
  | { action: 'thumbnail'; page: string }
  | { action: 'sheet'; fields: string; ranges?: string }

export async function driveFetch(file: DriveFile, preview: Preview, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted()
  const request = () => fetch(connectionPath(file.connectionId) + '/files/preview', {
    method: 'POST', signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...preview, grant: previewGrant(file) }),
  })
  let response = await request()
  if (response.status === 409) {
    await authorizeSelection(file, signal)
    response = await request()
  }
  if (response.ok) return response
  const data = await response.json().catch(() => null)
  throw new Error(data?.error || 'Google could not load this preview. Try refreshing it.')
}
