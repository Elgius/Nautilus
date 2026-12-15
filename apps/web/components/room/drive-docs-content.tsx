import type { CSSProperties } from 'react'

type Dimension = { magnitude?: number }
type Color = { color?: { rgbColor?: { red?: number; green?: number; blue?: number } } }
type TextStyle = {
  bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean
  baselineOffset?: string; link?: { url?: string }; fontSize?: Dimension
  weightedFontFamily?: { fontFamily?: string; weight?: number }
  foregroundColor?: Color; backgroundColor?: Color
}
type Run = {
  textRun?: { content?: string; textStyle?: TextStyle }
  inlineObjectElement?: { inlineObjectId: string }
  horizontalRule?: object; pageBreak?: object
  richLink?: { richLinkProperties?: { title?: string; uri?: string } }
  person?: { personProperties?: { name?: string } }
}
type Paragraph = {
  elements?: Run[]
  bullet?: { listId: string; nestingLevel?: number }
  paragraphStyle?: {
    namedStyleType?: string; alignment?: string; direction?: string; lineSpacing?: number
    spaceAbove?: Dimension; spaceBelow?: Dimension; indentStart?: Dimension
  }
}
type Cell = { content?: Block[]; tableCellStyle?: { columnSpan?: number; rowSpan?: number; backgroundColor?: Color } }
type Block = {
  paragraph?: Paragraph
  table?: { tableRows?: { tableCells?: Cell[] }[] }
  tableOfContents?: { content?: Block[] }
}
type Embedded = { title?: string; description?: string; imageProperties?: { contentUri?: string }; size?: { width?: Dimension } }
type TabContent = {
  body?: { content?: Block[] }
  lists?: Record<string, { listProperties?: { nestingLevels?: { glyphType?: string; glyphSymbol?: string; startNumber?: number }[] } }>
  inlineObjects?: Record<string, { inlineObjectProperties?: { embeddedObject?: Embedded } }>
}
export type DocsTab = { tabId?: string; title?: string; documentTab?: TabContent; childTabs?: DocsTab[] }
export type DocsResponse = TabContent & { tabs?: DocsTab[] }

export function documentTabs(doc: DocsResponse): DocsTab[] {
  function flatten(tab: DocsTab): DocsTab[] {
    return [tab, ...(tab.childTabs ?? []).flatMap(flatten)]
  }
  return doc.tabs?.length ? doc.tabs.flatMap(flatten) : doc.body ? [{ documentTab: doc }] : []
}

function color(value?: Color) {
  const rgb = value?.color?.rgbColor
  if (rgb) return 'rgb(' + [rgb.red, rgb.green, rgb.blue].map(n => Math.round((n ?? 0) * 255)).join(',') + ')'
}

function points(size?: Dimension) {
  if (size?.magnitude !== undefined) return size.magnitude + 'pt'
}

function runStyle(style?: TextStyle): CSSProperties {
  const font = style?.weightedFontFamily
  return {
    fontWeight: style?.bold ? 700 : font?.weight,
    fontFamily: font?.fontFamily && /^[\w -]+$/.test(font.fontFamily) ? '"' + font.fontFamily + '", sans-serif' : undefined,
    fontSize: points(style?.fontSize),
    fontStyle: style?.italic ? 'italic' : undefined,
    verticalAlign: style?.baselineOffset === 'SUPERSCRIPT' ? 'super' : style?.baselineOffset === 'SUBSCRIPT' ? 'sub' : undefined,
    textDecoration: [style?.underline && 'underline', style?.strikethrough && 'line-through'].filter(Boolean).join(' ') || undefined,
    color: color(style?.foregroundColor), backgroundColor: color(style?.backgroundColor),
  }
}

function Inline({ run, content }: { run: Run; content: TabContent }) {
  if (run.pageBreak || run.horizontalRule) return <span className={run.pageBreak ? 'my-6 block border-t border-dashed' : 'my-2 block border-t'} />
  if (run.inlineObjectElement) {
    const object = content.inlineObjects?.[run.inlineObjectElement.inlineObjectId]?.inlineObjectProperties?.embeddedObject
    const src = object?.imageProperties?.contentUri
    const alt = object?.description || object?.title || 'Embedded image'
    // Keep temporary, authenticated Google image URLs out of the Next image proxy.
    if (!src || !/^https:\/\/[\w.-]+\.googleusercontent\.com\//i.test(src)) return <span>[{alt}]</span>
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="inline-block max-w-full" loading="lazy" referrerPolicy="no-referrer" src={src} alt={alt} style={{ width: points(object.size?.width) }} />
  }
  const rich = run.richLink?.richLinkProperties
  const style = run.textRun?.textStyle
  const label = run.textRun?.content?.replace(/\n$/, '') ?? rich?.title ?? rich?.uri ?? run.person?.personProperties?.name
  const href = style?.link?.url ?? rich?.uri
  if (href && /^https?:\/\//i.test(href)) {
    return <a href={href} className="text-blue-700 underline" style={runStyle(style)} target="_blank" rel="noopener noreferrer">{label}</a>
  }
  return <span style={runStyle(style)}>{label}</span>
}

const headings = new Map<string, 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'>([
  ['HEADING_1', 'h1'], ['HEADING_2', 'h2'], ['HEADING_3', 'h3'], ['HEADING_4', 'h4'],
  ['HEADING_5', 'h5'], ['HEADING_6', 'h6'], ['TITLE', 'h1'],
])
const alignment = { CENTER: 'center', END: 'end', JUSTIFIED: 'justify', START: 'start' } as const

function Blocks({ blocks, content }: { blocks?: Block[]; content: TabContent }) {
  const counts = new Map<string, number[]>()
  return blocks?.map(({ paragraph, table, tableOfContents }, index) => {
    if (table) return <div key={index} className="my-3 overflow-x-auto">
      <table className="w-full border-collapse"><tbody>
        {table.tableRows?.map((row, i) => <tr key={i}>
          {row.tableCells?.map(({ content: cells, tableCellStyle: cell }, j) =>
            <td key={j} className="min-w-16 border border-neutral-400 p-2 align-top" style={{ backgroundColor: color(cell?.backgroundColor) }}
              rowSpan={cell?.rowSpan} colSpan={cell?.columnSpan}><Blocks blocks={cells} content={content} /></td>)}
        </tr>)}
      </tbody></table>
    </div>
    if (tableOfContents) return <Blocks key={index} blocks={tableOfContents.content} content={content} />
    if (!paragraph) return null
    const { bullet, paragraphStyle: style } = paragraph
    const Tag = headings.get(style?.namedStyleType ?? '') ?? 'p'
    const depth = bullet?.nestingLevel ?? 0
    let marker: string | undefined
    if (bullet) {
      const level = content.lists?.[bullet.listId]?.listProperties?.nestingLevels?.[depth]
      const levels = counts.get(bullet.listId) ?? []
      levels.length = depth + 1
      levels[depth] = (levels[depth] ?? (level?.startNumber ?? 1) - 1) + 1
      counts.set(bullet.listId, levels)
      marker = level?.glyphSymbol || (level?.glyphType && level.glyphType !== 'GLYPH_TYPE_UNSPECIFIED' ? levels[depth] + '.' : '•')
    }
    return <Tag key={index} className={Tag === 'p' ? 'min-h-[1lh]' : 'text-xl font-semibold'} dir={style?.direction === 'RIGHT_TO_LEFT' ? 'rtl' : undefined}
      style={{
        textAlign: alignment[style?.alignment as keyof typeof alignment],
        lineHeight: style?.lineSpacing ? style.lineSpacing / 100 : undefined,
        marginBlockStart: points(style?.spaceAbove), marginBlockEnd: points(style?.spaceBelow),
        paddingInlineStart: bullet ? (depth + 1) * 24 : points(style?.indentStart),
      }}>
      {marker && <span className="-ms-6 inline-block w-6">{marker}</span>}
      {paragraph.elements?.map((run, i) => <Inline run={run} content={content} key={i} />)}
    </Tag>
  })
}

export function DocsContent({ tab }: { tab: DocsTab }) {
  const content = tab.documentTab
  if (!content?.body?.content?.length) return <p>This tab is empty.</p>
  return <Blocks blocks={content.body.content} content={content} />
}
