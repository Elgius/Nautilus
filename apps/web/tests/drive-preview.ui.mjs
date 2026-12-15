// Run with node after bun run build. Serve fixture data only, without OAuth or user files.
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const organization = { id: 'org', name: 'Test', slug: 'test' }
const session = { user: { id: 'user', name: 'Preview Tester', email: 'test@example.com', emailVerified: true, platformRole: 'user' }, memberships: [{ organizationId: 'org', role: 'owner', organization }], activeOrganization: organization }
const room = { id: 'demo', name: 'Demo room', category: 'General', status: 'READY', members: [], agents: [], stars: [], documents: [], lastActivityAt: new Date().toISOString() }
let connections = [{ id: 'first', email: 'one@example.org' }, { id: 'second', email: 'two@example.org' }]
function fixture(path) {
  if (path === '/api/me') return session
  if (path.endsWith('/rooms')) return { rooms: [room] }
  if (path.endsWith('/rooms/demo')) return { room, messages: [], nextCursor: null, storageConfigured: false, officeConfigured: false }
  if (path.endsWith('/attachments')) return { attachments: [] }
  if (path.endsWith('/work')) return { locked: false, queued: 0, versions: {}, activities: [] }
  if (path === '/api/google/connections') return { connections }
  if (path.endsWith('/picker')) return { key: 'fixture', appId: '123', token: 'sample' }
  return { agents: [], nextCursor: null }
}
const api = createServer((req, res) => {
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(fixture(req.url)))
})
await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
const base = 'http://127.0.0.1:3148'
const next = spawn(process.execPath, [fileURLToPath(import.meta.resolve('next/dist/bin/next')), 'start', '-H', '127.0.0.1', '-p', '3148'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, API_ORIGIN: 'http://127.0.0.1:' + api.address().port }, stdio: 'inherit',
})
let browser, page
try {
  for (let n = 0; n < 80; n++) {
    if (next.exitCode !== null) throw new Error('Preview server failed to start')
    try { await fetch(base + '/login'); break } catch { await new Promise(r => setTimeout(r, 100)) }
  }
  browser = await chromium.launch({ headless: true, channel: 'chrome' })
  const generator = await browser.newPage()
  await generator.setContent('<p>Page one</p><p style="break-before:page">Page two</p>')
  const pdf = await generator.pdf()
  await generator.close()
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log(m.text().slice(0,160)) })
  await page.context().addCookies([{ name:'fixture', value:'true', url:base }])
  await page.addInitScript(() => {
    window.drawnText = []
    const draw = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.drawnText.push(text)
      return draw.call(this, text, ...args)
    }
    window.gapi = { load(_, options) { options.callback() } }
    const types = ['document', 'spreadsheet', 'presentation', 'pdf']
    window.google = { picker: { DocsView: class {}, PickerBuilder: class {
      setDeveloperKey() { return this }
      setAppId() { return this }
      setOAuthToken() { return this }
      addView() { return this }
      setCallback(fn) { this.callback = fn; return this }
      build() { return this }
      dispose() {}
      setVisible() {
        const id = types.shift()
        const mimeType = id === 'pdf' ? 'application/pdf' : 'application/vnd.google-apps.' + id
        this.callback({ action: 'picked', docs: [{ id, name: 'Sample ' + id, mimeType, url: 'https://drive.google.com/' }] })
      }
    } } }
  })
  const tabs = ['Budget', 'Actuals', 'Filtered'].map((title, sheetId) => ({ properties: { title, sheetId, gridProperties: { rowCount:1200, columnCount:41 } },
    data: [{ rowMetadata: Array.from({ length: 500 }, () => ({ pixelSize: 21, hiddenByUser: sheetId === 1, hiddenByFilter: sheetId === 2 })), rowData: [{ values: [{formattedValue: title}, {formattedValue: '100'}] }] }] }))
  await page.route('**/*', async route => {
    const { hostname, pathname } = new URL(route.request().url())
    if (hostname !== '127.0.0.1') return route.abort()
    if (!pathname.startsWith('/api/')) return route.continue()
    if (pathname === '/api/google/connections/first' && route.request().method() === 'DELETE') {
      connections = connections.filter(account => account.id !== 'first')
      return route.fulfill({ json: { revoked: true } })
    }
    if (!pathname.includes('/files/')) return route.fulfill({ json: fixture(pathname) })
    assert.equal(route.request().headers().authorization, undefined)
    const { fileId, action, grant, ranges: range } = route.request().postDataJSON()
    const id = fileId ?? grant
    const account = id === 'document' ? 'first' : 'second'
    assert.ok(pathname.startsWith('/api/google/connections/' + account + '/files/'))
    if (pathname.endsWith('/authorize')) {
      const mimeType = id === 'pdf' ? 'application/pdf' : 'application/vnd.google-apps.' + id
      return route.fulfill({ json: { grant: id, name: 'Sample ' + id, mimeType } })
    }
    if (action === 'thumbnail') return route.fulfill({contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="blue"/></svg>'})
    if (action === 'pdf') return route.fulfill({contentType:'application/pdf',body:pdf})
    if (action === 'sheet') {
      if (!range) return route.fulfill({ json: { sheets: tabs.map(({properties}) => ({properties})) } })
      const tab = tabs.find(t => range.startsWith("'" + t.properties.title + "'!"))
      const data = structuredClone(tab.data)
      if (range.endsWith('!A501:A1200')) {
        const hidden = tab.properties.title === 'Actuals' ? 65 : 700
        data[0] = { rowMetadata: Array.from({ length: hidden }, () => ({ hiddenByFilter: true })) }
      } else if (range.endsWith('!A566:AO1065')) {
        data[0].rowMetadata = [{pixelSize: 29}]
      }
      return route.fulfill({json: { sheets: [{properties: tab.properties, data}] }})
    }
    if (action === 'document') return route.fulfill({json:{body:{content:[{paragraph:{elements:[{textRun:{content:'Formatted preview',textStyle:{bold:true}}}]}}]}}})
    return route.fulfill({json:{slides:[{objectId:'one'},{objectId:'two'}]}})
  })
  await page.goto(base + '/room-id=demo')
  const click = name => page.getByRole('button', { name, exact: true }).click()
  async function pick(email = 'two@example.org') {
    await click('Choose from Google Drive')
    await click(email)
  }
  await pick('one@example.org')
  await page.locator('article').getByText('Formatted preview').waitFor()
  console.log('Docs rendered')
  await pick()
  const grid = page.locator('[aria-label="Spreadsheet editor"] canvas:visible').first()
  await grid.waitFor()
  await page.waitForFunction(() => window.drawnText.join('').includes('Budget'))
  await click('Actuals')
  await grid.waitFor()
  assert.ok((await grid.boundingBox()).height > 100)
  await page.getByText('Preview · A566:AO1065').waitFor()
  await page.waitForFunction(() => window.drawnText.join('').includes('Actuals'))
  await click('Filtered')
  await page.getByText('All rows in this preview are hidden or filtered.').waitFor()
  await click('Show hidden rows')
  await page.waitForFunction(() => window.drawnText.join('').includes('Filtered'))
  await click('Restore visibility')
  await page.getByText('All rows in this preview are hidden or filtered.').waitFor()
  console.log('Sheets rendered')
  await pick()
  await page.getByAltText('Slide 1 of 2').waitFor()
  await click('Next slide')
  await page.getByAltText('Slide 2 of 2').waitFor()
  console.log('Slides rendered')
  await pick()
  await page.getByRole('img', {name:'PDF page 1'}).waitFor()
  await click('Next page')
  await page.getByRole('img', {name:'PDF page 2'}).waitFor()
  await click('Zoom in')
  await page.getByText('125%').waitFor()
  await click('Refresh preview')
  await page.getByRole('img', {name:'PDF page 1'}).waitFor()
  console.log('PDF rendered')
  await page.goto(base + '/workspace?view=Settings')
  await page.getByRole('button', { name: 'Connect another account' }).waitFor()
  await click('Disconnect one@example.org')
  await page.getByText('one@example.org').waitFor({ state: 'detached' })
  await page.getByText('two@example.org').waitFor()
  assert.equal(connections.length, 1)
  console.log('Personal accounts disconnect independently')
  assert.deepEqual(errors, [])
} catch (error) {
  if (page) console.error((await page.locator('body').innerText()).slice(-550))
  throw error
} finally {
  await browser?.close()
  next.kill()
  api.close()
}
