'use client'

import dynamic from 'next/dynamic'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { driveFetch } from '@/lib/drive-fetch'
import type { DriveFile } from '@/lib/google-picker'
import { firstVisibleRow, visibilityRequest, previewSize, previewWorkbook, sheetRequest, type SheetData, type SheetInfo } from '@/lib/drive-sheets'

const Grid = dynamic(() => import('./drive-sheets-grid'), { ssr: false, loading: () => <Loading /> })

function Loading() {
  return <p role="status" className="p-5 text-sm text-muted-foreground">Loading spreadsheet…</p>
}

function Workbook({ file }: { file: DriveFile }) {
  const [tabs, setTabs] = useState<SheetInfo[]>([])
  const [active, setActive] = useState<SheetInfo>()
  const [result, setResult] = useState<{ sheet: SheetData; offset: number; blocked: boolean }>()
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const content = useMemo(() => result && (!result.blocked || showHidden)
    ? previewWorkbook(file.title, result.sheet, result.offset, showHidden)
    : undefined, [file.title, result, showHidden])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function read(url: string) {
      const params = new URL(url).searchParams
      const response = await driveFetch(file, {
        action: 'sheet', fields: params.get('fields')!, ranges: params.get('ranges') ?? undefined,
      }, signal)
      const { sheets = [] } = await response.json() as { sheets?: SheetData[] }
      signal.throwIfAborted()
      return sheets
    }
    async function load() {
      if (!active) {
        const sheets = await read(sheetRequest(file.googleId))
        const visible = sheets.map(sheet => sheet.properties).filter(p => !p.hidden && p.gridProperties)
        if (!visible.length) throw new Error('There are no visible worksheets to preview.')
        setTabs(visible)
        setActive(visible[0])
        return
      }
      const readTab = async (url: string) => {
        const sheet = (await read(url)).find(s => s.properties.sheetId === active.sheetId && !s.properties.hidden)
        if (!sheet) throw new Error('This worksheet changed. Refresh the preview.')
        return sheet
      }
      let sheet = await readTab(sheetRequest(file.googleId, active))
      let offset = 0
      const { rows } = previewSize(sheet.properties)
      if (firstVisibleRow(sheet, rows) < 0 && rows < sheet.properties.gridProperties.rowCount) {
        const { url, count } = visibilityRequest(file.googleId, sheet.properties)
        const next = firstVisibleRow(await readTab(url), count)
        if (next >= 0) {
          offset = rows + next
          sheet = await readTab(sheetRequest(file.googleId, sheet.properties, offset))
        }
      }
      if (!signal.aborted) setResult({ sheet, offset, blocked: firstVisibleRow(sheet, previewSize(sheet.properties, offset).rows) < 0 })
    }
    load().catch(reason => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load this spreadsheet.')
    })
    return () => controller.abort()
  }, [file, active, attempt])

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    {active && <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
      <div role="group" aria-label="Worksheets" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {tabs.map(tab => <Button key={tab.sheetId} size="sm" variant={tab === active ? 'secondary' : 'ghost'}
          aria-pressed={tab === active} onClick={() => {
            if (tab === active) return
            setResult(undefined)
            setShowHidden(false)
            setError('')
            setActive(tab)
          }}>{tab.title}</Button>)}
      </div>
      {previewSize(active).limited && <span className="text-xs text-muted-foreground">Preview · {previewSize(active, result?.offset).range}</span>}
    </div>}
    {result?.blocked && !error && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
      <span>{showHidden ? 'Showing hidden rows in this preview only.' : 'All rows in this preview are hidden or filtered.'}</span>
      <Button size="sm" variant="outline" onClick={() => setShowHidden(!showHidden)}>{showHidden ? 'Restore visibility' : 'Show hidden rows'}</Button>
    </div>}
    {error ? <div className="p-5 text-sm">
      <p role="alert">{error}</p>
      <Button className="mt-2" variant="outline" size="sm" onClick={() => {
        setError('')
        setResult(undefined)
        setShowHidden(false)
        setAttempt(n => n + 1)
      }}>Retry</Button>
    </div> : content ? <Grid initialContent={content} onError={setError} /> : !result && <Loading />}
  </div>
}

export function DriveSheets({ file }: { file: DriveFile }) {
  return <Workbook key={file.googleId} file={file} />
}
