export type DriveFile = { id: string; title: string; mimeType: string; url: string; text?: string }
type PickerConfig = { key: string; appId: string; token: string }
type PickerResult = { action: string; docs?: { id: string; name: string; mimeType: string; url: string }[] }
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

export async function pickDriveFile(signal: AbortSignal): Promise<DriveFile | undefined | null> {
  const config = await driveRequest<({ connected: true } & PickerConfig) | { connected: false }>('picker', 'POST')
  if (!config.connected) return null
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
  const fallback = 'https://drive.google.com/open?id=' + encodeURIComponent(file.id)
  const link = new URL(file.url || fallback)
  const selected: DriveFile = {
    id: 'drive-' + file.id, title: file.name, mimeType: file.mimeType,
    url: ['https://docs.google.com', 'https://drive.google.com'].includes(link.origin) ? link.href : fallback,
  }
  if (file.mimeType === 'application/vnd.google-apps.document') {
    const response = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(file.id) + '/export?mimeType=text%2Fplain', {
      headers: { Authorization: 'Bearer ' + config.token }, signal,
    }).catch(() => null)
    if (response?.ok) selected.text = await response.text()
  }
  return selected
}
