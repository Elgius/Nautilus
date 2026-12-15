import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstVisibleRow, visibilityRequest, previewSize, previewWorkbook, sheetRequest } from '../lib/drive-sheets'

const properties = { title: "O'Brien & Sales", sheetId: 0, gridProperties: { rowCount: 10000, columnCount: 300 } }

test('Drive requests worksheet metadata first and bounds one escaped range per worksheet', () => {
  const index = new URL(sheetRequest('book'))
  assert.equal(index.searchParams.has('ranges'), false)
  assert.equal(index.searchParams.get('fields')?.includes('rowData'), false)
  const grid = new URL(sheetRequest('book', properties))
  assert.equal(grid.searchParams.get('ranges'), "'O''Brien & Sales'!A1:AZ500")
  assert.equal(grid.searchParams.get('fields')?.includes('formattedValue'), true)
  assert.equal(grid.searchParams.get('fields')?.includes('userEnteredValue'), false)
  assert.deepEqual(previewSize({ ...properties, gridProperties: { rowCount: 12, columnCount: 27 } }),
    { rows: 12, columns: 27, range: 'A1:AA12', limited: false })
})

test('Sheets preview preserves Google display strings, styling, hidden rows and clipped merges', () => {
  const { snapshot } = previewWorkbook('Notes', {
    properties, merges: [{ endRowIndex: 1, endColumnIndex: 100 }, { startRowIndex: 501, endRowIndex: 502, endColumnIndex: 3 }],
    data: [{
      rowMetadata: [{ pixelSize: 32 }, { hiddenByFilter: true }], columnMetadata: [{ pixelSize: 150 }],
      rowData: [
        { values: [{ formattedValue: '0012', effectiveFormat: { backgroundColor: { red: 1 }, textFormat: { bold: true } } }] },
        { values: [{ formattedValue: '=A1' }, {}, { formattedValue: '$1,250.00' }] },
      ],
    }],
  })
  const sheet = snapshot.sheets[snapshot.sheetOrder[0]]
  assert.equal(sheet?.name, properties.title)
  assert.equal(sheet?.cellData?.[0][0].v, '0012')
  assert.deepEqual(sheet?.cellData?.[0][0].s, { bg: { rgb: '#ff0000' }, bl: 1, it: 0, ht: 1, vt: 3, tb: 1 })
  assert.deepEqual(sheet?.cellData?.[1][0], { v: '=A1', t: 1 })
  assert.equal(sheet?.cellData?.[1][2].v, '$1,250.00')
  assert.equal(sheet?.rowData?.[1]?.hd, 1)
  assert.equal(sheet?.columnData?.[0]?.w, 150)
  assert.deepEqual(sheet?.mergeData, [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 51 }])
})

test('hidden prefix is skipped without shifting visible cell addresses or merges', () => {
  const sheet = { properties, data: [{ rowMetadata: [{ hiddenByUser: true }, { hiddenByFilter: true }, { pixelSize: 0 }] }] }
  assert.equal(firstVisibleRow(sheet, 3), -1)
  assert.equal(firstVisibleRow(sheet, 10), 3)
  const { url, count } = visibilityRequest('book', properties)
  assert.equal(count, 9500)
  assert.equal(new URL(url).searchParams.get('ranges'), "'O''Brien & Sales'!A501:A10000")
  assert.equal(new URL(url).searchParams.get('fields')?.includes('rowData'), false)
  assert.equal(previewSize(properties, 9998).range, 'A9999:AZ10000')
  const { snapshot } = previewWorkbook('Budget', {
    properties, data: [{ rowData: [{ values: [{ formattedValue: 'Visible' }] }] }],
    merges: [{ endRowIndex: 2, endColumnIndex: 2 }, { startRowIndex: 565, endRowIndex: 566, endColumnIndex: 3 }],
  }, 565)
  const tab = snapshot.sheets[snapshot.sheetOrder[0]]!
  assert.equal(tab.rowData?.[564]?.hd, 1)
  assert.equal(tab.cellData?.[565][0].v, 'Visible')
  assert.deepEqual(tab.mergeData, [{ startRow: 565, endRow: 565, startColumn: 0, endColumn: 2 }])
})
