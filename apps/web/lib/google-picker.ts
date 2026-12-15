export type DriveFile = { connectionId: string; id: string; googleId: string; title: string; mimeType: string; url: string; resourceKey?: string; editor?: { name: string; url: string } }
type PickerConfig = { key: string; appId: string; token: string }
type PickerResult = { action: string; docs?: { id: string; name: string; mimeType: string; url: string; resourceKey?: string }[] }
interface Builder {
  setDeveloperKey(key: string): Builder
  setAppId(appId: string): Builder
  setOAuthToken(token: string): Builder
  addView(view: unknown): Builder
  setCallback(callback: (result: PickerResult) => void): Builder
  build(): { setVisible(visible: boolean): void; dispose(): void }
}
type PickerWindow = Window & {
  gapi?: { load(name: string, options: { callback(): void; onerror(): void }): void }
  google?: { picker?: { PickerBuilder: new () => Builder; DocsView: new () => unknown } }
}

export async function driveRequest<T>(path: string, method = 'GET'): Promise<T> {
  const response = await fetch('/api/google/' + path, { method, cache: 'no-store' })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || 'Could not reach Google Drive.')
  return data
}

export const connectionPath = (id: string) => '/api/google/connections/' + encodeURIComponent(id)

// File grants stay in memory and never become room document metadata.
const grants = new WeakMap<DriveFile, string>()
export const previewGrant = (file: DriveFile) => grants.get(file)

export async function authorizeSelection(file: DriveFile, signal: AbortSignal) {
  const response = await fetch(connectionPath(file.connectionId) + '/files/authorize', {
    method: 'POST', signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileId: file.googleId, resourceKey: file.resourceKey }),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.grant) throw new Error(data?.error || 'Could not authorize this Drive file.')
  grants.set(file, data.grant)
  return data as { name: string; mimeType: string }
}

const editors = new Map([
  ['application/vnd.google-apps.document', { name: 'Docs', path: 'document' }],
  ['application/vnd.google-apps.spreadsheet', { name: 'Sheets', path: 'spreadsheets' }],
  ['application/vnd.google-apps.presentation', { name: 'Slides', path: 'presentation' }],
])

let loading: Promise<void> | undefined
function loadPicker() {
  const browser = window as PickerWindow
  if (!loading) {
    loading = new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('Could not load Google Picker. Check your connection and try again.'))
      const timer = window.setTimeout(fail, 20000)
      const load = () => browser.gapi?.load('picker', { callback() { clearTimeout(timer); resolve() }, onerror: fail })
      if (browser.gapi) return load()
      const script = document.createElement('script')
      script.src = 'https://apis.google.com/js/api.js'
      script.onload = load
      script.onerror = fail
      document.head.appendChild(script)
    }).catch(error => { loading = undefined; throw error })
  }
  return loading
}

export async function pickDriveFile(connectionId: string, signal: AbortSignal): Promise<DriveFile | undefined> {
  const config = await driveRequest<PickerConfig>('connections/' + encodeURIComponent(connectionId) + '/picker', 'POST')
  signal.throwIfAborted()
  await loadPicker()
  signal.throwIfAborted()
  const picker = (window as PickerWindow).google?.picker
  if (!picker) throw new Error('Google Picker is unavailable.')
  const file = await new Promise<NonNullable<PickerResult['docs']>[number] | undefined>((resolve, reject) => {
    const dialog = new picker.PickerBuilder()
      .setDeveloperKey(config.key).setAppId(config.appId).setOAuthToken(config.token)
      .addView(new picker.DocsView())
      .setCallback(result => {
        if (result.action === 'loaded') return
        signal.removeEventListener('abort', cancel)
        dialog.dispose()
        if (result.action === 'cancel') resolve(undefined)
        else if (result.action === 'picked' && result.docs?.[0]) resolve(result.docs[0])
        else reject(new Error('Google could not open this file. Try again.'))
      }).build()
    function cancel() { dialog.dispose(); resolve(undefined) }
    signal.addEventListener('abort', cancel, { once: true })
    dialog.setVisible(true)
  })
  if (!file) return
  const id = encodeURIComponent(file.id)
  const resourceKey = file.resourceKey || new URL(file.url || 'https://drive.google.com/').searchParams.get('resourcekey') || undefined
  const query = resourceKey ? '?resourcekey=' + encodeURIComponent(resourceKey) : ''
  const selected: DriveFile = {
    connectionId, id: 'drive-' + connectionId + '-' + file.id, googleId: file.id, title: file.name, mimeType: file.mimeType, resourceKey,
    url: 'https://drive.google.com/file/d/' + id + '/view' + query,
  }
  const { name, mimeType } = await authorizeSelection(selected, signal)
  selected.title = name
  selected.mimeType = mimeType
  const editor = editors.get(mimeType)
  if (editor) selected.editor = { name: editor.name, url: 'https://docs.google.com/' + editor.path + '/d/' + id + '/edit' + query }
  return selected
}
