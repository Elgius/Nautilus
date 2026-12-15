import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickDriveFile } from '../lib/google-picker'

test('Picker cancels cleanly and opens Docs privately without uploading or persisting files', async () => {
  let cancel = true
  let disposed = 0
  const calls: string[] = []
  class PickerBuilder {
    callback!: (event: unknown) => void
    setDeveloperKey(key: string) { assert.deepEqual(key, 'browser-key'); return this }
    setAppId(appId: string) { assert.deepEqual(appId, '123'); return this }
    setOAuthToken(token: string) { assert.deepEqual(token, 'access'); return this }
    addView() { return this }
    setCallback(fn: typeof this.callback) { this.callback = fn; return this }
    build() { return this }
    dispose() { disposed++ }
    setVisible() {
      this.callback({ action: 'loaded' })
      this.callback(cancel ? { action: 'cancel' } : { action: 'picked', docs: [{
        id: 'doc1', name: 'Notes', mimeType: 'application/vnd.google-apps.document', url: 'https://example.com',
      }] })
    }
  }
  const browser = {
    setTimeout, gapi: { load(_: string, options: { callback(): void }) { options.callback() } },
    google: { picker: { DocsView: class {}, PickerBuilder } },
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push(String(url))
    if (url === '/api/google/picker') return Response.json({ connected: true, token: 'access', appId: '123', key: 'browser-key' })
    assert.deepEqual(init?.headers, { Authorization: 'Bearer access' })
    return new Response('Sample text')
  }
  try {
    assert.equal(await pickDriveFile(new AbortController().signal), undefined)
    cancel = false
    const doc = await pickDriveFile(new AbortController().signal)
    assert.deepEqual(doc?.text, 'Sample text')
    assert.deepEqual(doc?.url, 'https://drive.google.com/open?id=doc1')
    assert.deepEqual(disposed, 2)
    assert.deepEqual(calls, ['/api/google/picker', '/api/google/picker', 'https://www.googleapis.com/drive/v3/files/doc1/export?mimeType=text%2Fplain'])
  } finally {
    globalThis.fetch = originalFetch
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
