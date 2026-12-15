'use client'

import { createUniver, LocaleType } from '@univerjs/presets'
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core'
import SheetsEnUS from '@univerjs/preset-sheets-core/locales/en-US'
import '@univerjs/preset-sheets-core/lib/index.css'
import UniverEditorCore, { type OfficeEditorProps } from './univer-editor-core'

function createEditor(container: HTMLDivElement) {
  return createUniver({
    locale: LocaleType.EN_US,
    locales: { [LocaleType.EN_US]: SheetsEnUS },
    presets: [UniverSheetsCorePreset({
      container, header: false, toolbar: false, formulaBar: false, footer: false,
      contextMenu: false, disableAutoFocus: true,
    })],
  })
}

const noop = () => {}

export default function DriveSheetsGrid(props: Pick<OfficeEditorProps, 'initialContent' | 'onError'>) {
  return <UniverEditorCore {...props} readOnly createEditor={createEditor} onReady={noop} onDirty={noop} onSuspend={noop} />
}
