import { z } from 'zod'
import { validateOfficeContent } from '../office-content'

const style = z.strictObject({
  bold: z.boolean().optional(), italic: z.boolean().optional(),
  fontSize: z.number().positive().max(400).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
})
const fields = {
  requestId: z.uuid().describe('Stable creation ID. Reuse this ID and identical input when retrying; never generate a new ID for an uncertain result.'),
  title: z.string().trim().min(1).max(150), category: z.string().trim().min(1).max(70).default('Notes'),
  changeSummary: z.string().trim().min(1).max(500),
}
// Univer snapshot NamedStyleType values for Title, Heading 1, and Heading 2.
const paragraphRoles = {
  title: { namedStyleType: 2, fontSize: 28, color: '#142D45', bold: true, spaceAbove: 0, spaceBelow: 10 },
  metadata: { fontSize: 10, color: '#526578', spaceAbove: 0, spaceBelow: 10 },
  lead: { fontSize: 14, color: '#344F66', spaceAbove: 0, spaceBelow: 12 },
  heading: { namedStyleType: 4, fontSize: 18, color: '#086561', bold: true, spaceAbove: 18, spaceBelow: 6, outlineLevel: 0 },
  subheading: { namedStyleType: 5, fontSize: 14, color: '#142D45', bold: true, spaceAbove: 12, spaceBelow: 4, outlineLevel: 1 },
} as const
export const createDocumentInput = z.strictObject({ ...fields,
  layout: z.literal('plain').optional().describe('Use only when the user requests plain or unformatted content. Otherwise the server applies document layout defaults.'),
  paragraphs: z.array(z.strictObject({
    text: z.string().max(100_000).regex(/^[^\x00-\x08\x0a-\x1f]*$/),
    role: z.enum(['title', 'metadata', 'lead', 'heading', 'subheading', 'body']).optional()
      .describe('Use title for the visible title, metadata for a short byline or date, lead for a concise opening takeaway, heading and subheading for nested sections, and body for prose. An opening paragraph matching the file title defaults to title.'),
    style: style.extend({ fontFamily: z.string().trim().min(1).max(200).optional() }).optional(),
  })).min(1).max(1000),
}).refine((input) => input.paragraphs.reduce((size, p) => size + p.text.length, 0) <= 100_000, 'Keep document text within 100,000 characters.')
export const createSpreadsheetInput = z.strictObject({ ...fields,
  sheets: z.array(z.strictObject({
    name: z.string().trim().min(1).max(31).regex(/^[^\\/?:*\[\]]+$/),
    rows: z.number().int().min(1).max(1_048_576).optional(),
    columns: z.number().int().min(1).max(16_384).optional(),
    cells: z.array(z.strictObject({
      row: z.number().int().min(0).max(1_048_575), column: z.number().int().min(0).max(16_383),
      value: z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]).optional(),
      formula: z.string().startsWith('=').max(10_000).optional(), style: style.optional(),
    }).refine((cell) => cell.formula === undefined || cell.value === undefined, 'Use either a literal value or a formula.')).max(10_000),
  })).min(1).max(100),
}).superRefine(({ sheets }, ctx) => {
  if (new Set(sheets.map((sheet) => sheet.name.toLowerCase())).size !== sheets.length) ctx.addIssue({ code: 'custom', message: 'Sheet names must be unique.' })
  if (sheets.reduce((count, sheet) => count + sheet.cells.length, 0) > 10_000) ctx.addIssue({ code: 'custom', message: 'Limit creation to 10,000 cells.' })
  for (const sheet of sheets) {
    const positions = new Set<string>()
    for (const cell of sheet.cells) {
      const key = `${cell.row}:${cell.column}`
      if (positions.has(key) || cell.row >= (sheet.rows ?? 1_048_576) || cell.column >= (sheet.columns ?? 16_384)) ctx.addIssue({ code: 'custom', message: 'Cells must have unique positions within sheet dimensions.' })
      positions.add(key)
    }
  }
})
export type DocumentCreation = ({ kind: 'DOCUMENT' } & z.infer<typeof createDocumentInput>) | ({ kind: 'SPREADSHEET' } & z.infer<typeof createSpreadsheetInput>)
export type CreationResult = { documentId: string; versionId: string; versionNumber: number; requestId: string; saved: true; replayed: boolean }

export function parseCreation(input: DocumentCreation): DocumentCreation {
  const { kind, ...data } = input
  const parsed: DocumentCreation = kind === 'DOCUMENT' ? { kind, ...createDocumentInput.parse(data) } : { kind, ...createSpreadsheetInput.parse(data) }
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > 120_000) throw new Error('Keep creation input within 120 KB.')
  return parsed
}
function textStyle(input: z.infer<typeof style> & { fontFamily?: string } = {}) {
  return { ...(input.fontFamily ? { ff: input.fontFamily } : {}),
    ...(input.bold === undefined ? {} : { bl: input.bold ? 1 : 0 }),
    ...(input.italic === undefined ? {} : { it: input.italic ? 1 : 0 }),
    ...(input.fontSize === undefined ? {} : { fs: input.fontSize }), ...(input.color ? { cl: { rgb: input.color } } : {}) }
}
export function creationContent(input: DocumentCreation, id: string) {
  if (input.kind === 'DOCUMENT') {
    let dataStream = ''
    const textRuns: { st: number; ed: number; ts: ReturnType<typeof textStyle> }[] = []
    const plain = input.layout === 'plain'
    const inferTitle = !input.paragraphs.some((paragraph) => paragraph.role === 'title')
    const firstText = input.paragraphs.findIndex(({ text }) => !!text.trim())
    const paragraphs = input.paragraphs.map(({ text, role, style }, index) => {
      const matchesTitle = inferTitle && index === firstText && text.trim().toLowerCase() === input.title.toLowerCase()
      const paragraphRole = role ?? (matchesTitle ? 'title' : 'body')
      const preset = plain || paragraphRole === 'body' ? undefined : paragraphRoles[paragraphRole]
      const runStyle = plain ? style : {
        fontFamily: 'Arial', fontSize: preset?.fontSize ?? 12, color: preset?.color ?? '#243342',
        ...(preset && 'bold' in preset ? { bold: preset.bold } : {}), ...style,
      }
      const start = dataStream.length
      dataStream += text
      const end = dataStream.length
      if (runStyle && text.length) textRuns.push({ st: start, ed: end, ts: textStyle(runStyle) })
      const paragraphId = `paragraph-${index}`
      const paragraphStyle = preset && {
        ...('namedStyleType' in preset ? { namedStyleType: preset.namedStyleType } : {}),
        spaceAbove: { v: preset.spaceAbove },
        spaceBelow: { v: preset.spaceBelow },
        ...(paragraphRole === 'lead' ? {} : { keepNext: 1 }),
        ...('outlineLevel' in preset ? { headingId: paragraphId, outlineLevel: preset.outlineLevel } : {}),
      }
      dataStream += '\r'
      return { startIndex: end, paragraphId, ...(paragraphStyle ? { paragraphStyle } : {}) }
    })
    return validateOfficeContent(input.kind, { format: 'univer', kind: input.kind, snapshot: { id, title: input.title,
      documentStyle: {
        documentFlavor: 1, pageSize: { width: 794, height: 1123 }, marginTop: 72, marginBottom: 72, marginLeft: 72, marginRight: 72,
        ...(!plain ? { defaultParagraphStyle: { lineSpacing: 1.2, spaceBelow: { v: 8 } } } : {}),
      },
      body: { dataStream: dataStream + '\n', paragraphs, textRuns },
    } })
  }
  const sheets = Object.fromEntries(input.sheets.map((sheet, index) => {
    const sheetId = `sheet-${index + 1}`
    const cellData: Record<number, Record<number, unknown>> = {}
    for (const cell of sheet.cells) {
      const value = cell.formula !== undefined ? { f: cell.formula } : cell.value == null ? {} : {
        v: cell.value, t: typeof cell.value === 'number' ? 2 : typeof cell.value === 'boolean' ? 3 : 1,
      }
      ;(cellData[cell.row] ??= {})[cell.column] = { ...value, ...(cell.style ? { s: textStyle(cell.style) } : {}) }
    }
    return [sheetId, { id: sheetId, name: sheet.name, cellData,
      rowCount: sheet.rows ?? Math.max(100, ...sheet.cells.map((cell) => cell.row + 1)),
      columnCount: sheet.columns ?? Math.max(26, ...sheet.cells.map((cell) => cell.column + 1)),
    }]
  }))
  return validateOfficeContent(input.kind, { format: 'univer', kind: input.kind, snapshot: {
    id, name: input.title, appVersion: '1.2.0', locale: 'enUS', styles: {}, sheetOrder: Object.keys(sheets), sheets,
  } })
}
