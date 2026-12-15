// Run separately with bun apps/web/tests/drive-slides.ui.mjs to isolate the DOM and mock.
import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { GlobalWindow } from 'happy-dom'

const dom = new GlobalWindow({ url: 'http://localhost:3000' })
Object.assign(globalThis, { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
for (const key of ['HTMLElement', 'HTMLSelectElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver']) {
  globalThis[key] = dom[key]
}
const calls = []
mock.module('@/lib/drive-fetch', () => ({
  async driveFetch(file, url, signal) {
    assert.equal(signal.aborted, false)
    calls.push(url)
    if (file.googleId === 'empty') return Response.json({})
    if (url.includes('/pages/')) {
      return Response.json({ contentUrl: 'https://lh3.googleusercontent.com/image' + calls.length })
    }
    return Response.json({ slides: [{ objectId: 'first' }, { objectId: 'second' }] })
  },
}))
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { DriveSlides } = await import('../components/room/drive-slides')
const container = document.createElement('div')
document.body.append(container)
const root = createRoot(container)
const image = () => container.querySelector('img')
const render = googleId => act(async () => root.render(createElement(DriveSlides, { file: { googleId } })))
try {
  await render('deck')
  assert.equal(calls.length, 2)
  assert.equal(calls[0], 'https://slides.googleapis.com/v1/presentations/deck?fields=slides(objectId)')
  assert.match(calls[1], /pages\/first\/thumbnail/)
  assert.ok(container.querySelector('[aria-label="Previous slide"]').disabled)
  await act(async () => image().dispatchEvent(new dom.Event('load')))
  assert.equal(image().hidden, false)
  assert.equal(image().alt, 'Slide 1 of 2')
  await act(async () => container.querySelector('[aria-label="Next slide"]').click())
  assert.equal(image().alt, 'Slide 2 of 2')
  assert.match(calls[2], /pages\/second\/thumbnail/)
  assert.ok(container.querySelector('[aria-label="Next slide"]').disabled)
  await act(async () => container.querySelector('[aria-label="Previous slide"]').click())
  assert.equal(calls.length, 3)
  await act(async () => image().dispatchEvent(new dom.Event('error')))
  assert.match(container.textContent, /Unable to display this slide/)
  await act(async () => container.querySelector('[role="alert"] button').click())
  assert.equal(calls.length, 4)
  assert.equal(image().alt, 'Slide 1 of 2')
  await render('empty')
  assert.match(container.textContent, /no slides/)
  assert.equal(image(), null)
  console.log('Slides preview navigation, thumbnail reuse, retry and empty state passed.')
} finally {
  await act(async () => root.unmount())
  dom.happyDOM.abort()
}
