import { test } from 'node:test'
import assert from 'node:assert/strict'
import { driveFetch } from '../lib/drive-fetch'
import { pickDriveFile } from '../lib/google-picker'

test('Picker cancels cleanly and opens Docs privately without uploading or persisting files', async () => {
  let cancel = true
  let mimeType = 'application/vnd.google-apps.document'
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
        id: 'doc1', name: 'Notes', mimeType, url: 'https://example.com',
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
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer access')
    return new Response('Sample text')
  }
  try {
    assert.equal(await pickDriveFile(new AbortController().signal), undefined)
    cancel = false
    const doc = await pickDriveFile(new AbortController().signal)
    assert.ok(doc)
    assert.equal(JSON.stringify(doc).includes('access'), false)
    assert.equal(doc?.url, 'https://drive.google.com/file/d/doc1/view')
    assert.equal(doc.editor?.url, 'https://docs.google.com/document/d/doc1/edit')
    assert.deepEqual(disposed, 2)
    assert.deepEqual(calls, ['/api/google/picker', '/api/google/picker'])
    const signal = new AbortController().signal
    await assert.rejects(driveFetch(doc, 'https://docs.googleapis.com.example.org/', signal))
    assert.equal(await (await driveFetch(doc, 'https://docs.googleapis.com/v1/documents/doc1', signal)).text(), 'Sample text')
    for (const [type, path] of [['spreadsheet', 'spreadsheets'], ['presentation', 'presentation']]) {
      mimeType = 'application/vnd.google-apps.' + type
      const file = await pickDriveFile(signal)
      assert.equal(file?.editor?.url, 'https://docs.google.com/' + path + '/d/doc1/edit')
    }
    mimeType = 'application/pdf'
    const pdf = await pickDriveFile(new AbortController().signal)
    assert.equal(pdf?.editor, undefined)
    assert.equal(pdf?.url, 'https://drive.google.com/file/d/doc1/view')
  } finally {
    globalThis.fetch = originalFetch
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('preview retries an expired Google credential once and forwards resource keys', async () => {
  const file = { id: 'drive-item', title: 'Demo', googleId: 'item', resourceKey: 'key', url: 'https://drive.google.com/file/d/item/view', mimeType: 'application/pdf' }
  const originalFetch = globalThis.fetch
  let grants = 0
  globalThis.fetch = async (url, init) => {
    if (url === '/api/google/picker') return Response.json({ connected: true, token: 'token' + ++grants })
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('X-Goog-Drive-Resource-Keys'), 'item/key')
    return new Response(null, { status: headers.get('Authorization') === 'Bearer token2' ? 200 : 401 })
  }
  try {
    const url = 'https://www.googleapis.com/drive/v3/files/item?alt=media'
    const response = await driveFetch(file, url, new AbortController().signal)
    assert.equal(response.status, 200)
    assert.equal(grants, 2)
    await assert.rejects(driveFetch(file, url, AbortSignal.abort()))
    assert.equal(grants, 2)
  } finally { globalThis.fetch = originalFetch }
})
