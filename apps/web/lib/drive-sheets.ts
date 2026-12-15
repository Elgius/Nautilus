import type { ICellData, IWorksheetData } from '@univerjs/presets'
import { officeContent } from './office-content'

export type SheetInfo = {
  sheetId: number
  title: string
  hidden?: boolean
  gridProperties: { rowCount: number; columnCount: number }
}
type Color = { red?: number; green?: number; blue?: number }
type Dimension = { pixelSize?: number; hiddenByUser?: boolean; hiddenByFilter?: boolean }
type SheetCell = {
  formattedValue?: string
  effectiveFormat?: {
    textFormat?: { bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean; fontSize?: number; foregroundColor?: Color }
    backgroundColor?: Color
    horizontalAlignment?: string
    verticalAlignment?: string
    wrapStrategy?: string
  }
}
type Grid = { rowData?: { values?: SheetCell[] }[]; rowMetadata?: Dimension[]; columnMetadata?: Dimension[] }
export type SheetData = {
  properties: SheetInfo
  merges?: { startRowIndex?: number; endRowIndex: number; startColumnIndex?: number; endColumnIndex: number }[]
  data?: Grid[]
}

const metadata = 'properties(sheetId,title,hidden,gridProperties(rowCount,columnCount))'
const dimensions = 'pixelSize,hiddenByFilter,hiddenByUser'
const format = 'backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat(bold,italic,underline,strikethrough,fontSize,foregroundColor)'
const grid = `rowMetadata(${dimensions}),columnMetadata(${dimensions}),rowData(values(formattedValue,effectiveFormat(${format})))`

// Fetch one visible worksheet at a time, including only the displayed values and styles.
export function sheetRequest(id: string, sheet?: SheetInfo, offset = 0) {
  const url = new URL('https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(id))
  url.searchParams.set('fields', sheet ? `sheets(${metadata},merges,data(${grid}))` : `sheets(${metadata})`)
  if (sheet) url.searchParams.set('ranges', `'${sheet.title.replaceAll("'", "''")}'!${previewSize(sheet, offset).range}`)
  return url.href
}

export function previewSize({ gridProperties }: SheetInfo, offset = 0) {
  const rows = Math.min(500, gridProperties.rowCount - offset)
  const columns = Math.min(52, gridProperties.columnCount)
  const column = (columns > 26 ? 'A' : '') + String.fromCharCode(65 + (columns - 1) % 26)
  return { rows, columns, range: `A${offset + 1}:${column}${offset + rows}`, limited: rows < gridProperties.rowCount || columns < gridProperties.columnCount }
}

function hidden(axis?: Dimension) {
  return !!(axis?.hiddenByUser || axis?.hiddenByFilter || axis?.pixelSize === 0)
}

export function firstVisibleRow(sheet: SheetData, count: number) {
  const metadata = sheet.data?.[0]?.rowMetadata
  // Sheets can omit trailing default dimensions.
  for (let index = 0; index < count; index++) {
    if (!hidden(metadata?.[index])) return index
  }
  return -1
}

// Look past a fully hidden first window without downloading thousands of rows of cells.
export function visibilityRequest(id: string, sheet: SheetInfo) {
  const start = previewSize(sheet).rows
  const count = Math.min(10000, sheet.gridProperties.rowCount - start)
  const url = new URL(sheetRequest(id))
  url.searchParams.set('fields', `sheets(${metadata},data(rowMetadata(${dimensions})))`)
  url.searchParams.set('ranges', `'${sheet.title.replaceAll("'", "''")}'!A${start + 1}:A${start + count}`)
  return { url: url.href, count }
}

function rgb(color: Color) {
  return { rgb: '#' + [color.red, color.green, color.blue].map(n => Math.round((n ?? 0) * 255).toString(16).padStart(2, '0')).join('') }
}

function displayCell({ formattedValue, effectiveFormat: format }: SheetCell): ICellData {
  // Preserve Google-calculated display strings, including dates and formula results.
  // Never pass remote expressions to Univer's formula engine.
  const cell: ICellData = { v: formattedValue ?? '', t: 1 }
  if (!format) return cell
  const font = format.textFormat
  cell.s = {
    ...(format.backgroundColor && { bg: rgb(format.backgroundColor) }),
    ...(font?.foregroundColor && { cl: rgb(font.foregroundColor) }),
    ...(font?.fontSize && { fs: font.fontSize }),
    ...(font?.underline && { ul: { s: 1 } }),
    ...(font?.strikethrough && { st: { s: 1 } }),
    bl: font?.bold ? 1 : 0, it: font?.italic ? 1 : 0,
    ht: format.horizontalAlignment === 'RIGHT' ? 3 : format.horizontalAlignment === 'CENTER' ? 2 : 1,
    vt: format.verticalAlignment === 'TOP' ? 1 : format.verticalAlignment === 'MIDDLE' ? 2 : 3,
    tb: format.wrapStrategy === 'WRAP' ? 3 : format.wrapStrategy === 'CLIP' ? 2 : 1,
  }
  return cell
}

export function previewWorkbook(title: string, sheet: SheetData, offset = 0, showHidden = false) {
  const { rows, columns } = previewSize(sheet.properties, offset)
  const grid = sheet.data?.[0]
  const cellData: IWorksheetData['cellData'] = {}
  const columnData: IWorksheetData['columnData'] = {}
  const rowData: IWorksheetData['rowData'] = {}
  // Retain Google's row numbers and absolute merge coordinates after skipping a hidden prefix.
  for (let i = 0; i < offset; i++) rowData[i] = { hd: 1 }
  grid?.rowData?.slice(0, rows).forEach((row, r) => {
    row.values?.slice(0, columns).forEach((cell, c) => {
      if (cell.formattedValue === undefined && !cell.effectiveFormat) return
      const cells = cellData[offset + r] ??= {}
      cells[c] = displayCell(cell)
    })
  })
  grid?.columnMetadata?.slice(0, columns).forEach((axis, i) => {
    columnData[i] = { w: axis.pixelSize ?? 100, hd: axis.hiddenByUser || axis.hiddenByFilter ? 1 : 0 }
  })
  grid?.rowMetadata?.slice(0, rows).forEach((axis, i) => {
    rowData[offset + i] = { h: axis.pixelSize || 21, hd: !showHidden && hidden(axis) ? 1 : 0 }
  })
  const mergeData = (sheet.merges ?? []).map(merge => ({
    startRow: Math.max(offset, merge.startRowIndex ?? 0), endRow: Math.min(offset + rows, merge.endRowIndex) - 1,
    startColumn: merge.startColumnIndex ?? 0, endColumn: Math.min(columns, merge.endColumnIndex) - 1,
  })).filter(m => m.startRow <= m.endRow && m.startColumn < columns && (m.endColumn > m.startColumn || m.endRow > m.startRow))
  const workbook = officeContent('SPREADSHEET', crypto.randomUUID(), title)
  if (workbook.kind !== 'SPREADSHEET') throw new Error('Could not create a spreadsheet preview.')
  const id = 'sheet-' + sheet.properties.sheetId
  workbook.snapshot.sheetOrder = [id]
  workbook.snapshot.sheets = { [id]: {
    id, name: sheet.properties.title, rowCount: offset + rows, columnCount: columns, defaultColumnWidth: 100,
    defaultRowHeight: 21, cellData, rowData, columnData, mergeData,
  } }
  return workbook
}
