import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { DocsContent, documentTabs } from '../components/room/drive-docs-content'

test('Docs renders nested tabs in document order, keeping formatting and tables', () => {
  const tabs = documentTabs({ tabs: [
    { title: 'Overview', childTabs: [{ title: 'Budget', documentTab: { body: { content: [
      { paragraph: { paragraphStyle: { namedStyleType: 'HEADING_2' }, elements: [{ textRun: { content: 'Totals\n', textStyle: { bold: true } } }] } },
      { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: '$30' } }] } }] }] }] } },
    ] } } }] },
    { title: 'Appendix' },
  ] })
  assert.deepEqual(tabs.map(t => t.title), ['Overview', 'Budget', 'Appendix'])
  const html = renderToStaticMarkup(<DocsContent tab={tabs[1]} />)
  assert.match(html, /<h2.*font-weight:700.*Totals/)
  assert.match(html, /<table.*<td.*\$30/)
})

test('Docs keeps text inert, blocks unsafe links and never embeds external tracking URLs', () => {
  const tabs = documentTabs({
    body: { content: [{ paragraph: { elements: [
      { textRun: { content: '<script>', textStyle: { link: { url: 'javascript:alert(1)' } } } },
      { textRun: { content: 'Source', textStyle: { link: { url: 'https://example.org' } } } },
      { inlineObjectElement: { inlineObjectId: 'image' } },
    ] } }] },
    inlineObjects: { image: { inlineObjectProperties: { embeddedObject: { imageProperties: { contentUri: 'https://tracker.example.org/image.png' } } } } },
  })
  const html = renderToStaticMarkup(<DocsContent tab={tabs[0]} />)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /href="https:\/\/example.org"/)
  assert.doesNotMatch(html, /<script>|javascript:|tracker.example.org/)
})
