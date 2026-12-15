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
    if (url === '/api/google/connections/first/picker') return Response.json({ connected: true, token: 'access', appId: '123', key: 'browser-key' })
    assert.equal(new Headers(init?.headers).has('Authorization'), false)
    if (String(url).endsWith('/authorize')) return Response.json({ name: 'Verified title', mimeType, grant: 'private-grant' })
    assert.equal(url, '/api/google/connections/first/files/preview')
    assert.deepEqual(JSON.parse(String(init?.body)), { action: 'document', grant: 'private-grant' })
    return new Response('Sample text')
  }
  try {
    assert.equal(await pickDriveFile('first', new AbortController().signal), undefined)
    cancel = false
    const doc = await pickDriveFile('first', new AbortController().signal)
    assert.ok(doc)
    assert.equal(JSON.stringify(doc).includes('access'), false)
    assert.equal(doc?.url, 'https://drive.google.com/file/d/doc1/view')
    assert.equal(doc.editor?.url, 'https://docs.google.com/document/d/doc1/edit')
    assert.deepEqual(disposed, 2)
    assert.deepEqual(calls, ['/api/google/connections/first/picker', '/api/google/connections/first/picker', '/api/google/connections/first/files/authorize'])
    const signal = new AbortController().signal
    assert.equal(doc.title, 'Verified title')
    assert.equal(JSON.stringify(doc).includes('private-grant'), false)
    assert.equal(await (await driveFetch(doc, { action: 'document' }, signal)).text(), 'Sample text')
    for (const [type, path] of [['spreadsheet', 'spreadsheets'], ['presentation', 'presentation']]) {
      mimeType = 'application/vnd.google-apps.' + type
      const file = await pickDriveFile('first', signal)
      assert.equal(file?.editor?.url, 'https://docs.google.com/' + path + '/d/doc1/edit')
    }
    mimeType = 'application/pdf'
    const pdf = await pickDriveFile('first', new AbortController().signal)
    assert.equal(pdf?.editor, undefined)
    assert.equal(pdf?.url, 'https://drive.google.com/file/d/doc1/view')
  } finally {
    globalThis.fetch = originalFetch
    if (original) Object.defineProperty(globalThis, 'window', original)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('expired preview reauthorizes only the original selection and respects cancellation', async () => {
  const file = { connectionId: 'second', id: 'drive-item', title: 'Demo', googleId: 'item', resourceKey: 'key', url: 'https://drive.google.com/file/d/item/view', mimeType: 'application/pdf' }
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls++
    if (url === '/api/google/connections/second/files/authorize') {
      assert.deepEqual(JSON.parse(String(init?.body)), { fileId: 'item', resourceKey: 'key' })
      return Response.json({ grant: 'renewed' })
    }
    assert.equal(url, '/api/google/connections/second/files/preview')
    return new Response(null, { status: JSON.parse(String(init?.body)).grant === 'renewed' ? 200 : 409 })
  }
  try {
    const response = await driveFetch(file, { action: 'pdf' }, new AbortController().signal)
    assert.equal(response.status, 200)
    assert.equal(calls, 3)
    await assert.rejects(driveFetch(file, { action: 'pdf' }, AbortSignal.abort()))
    assert.equal(calls, 3)
  } finally { globalThis.fetch = originalFetch }
})
