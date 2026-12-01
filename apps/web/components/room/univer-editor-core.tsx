'use client';

import { useEffect, useEffectEvent, useRef } from 'react';
import { CommandType, type createUniver } from '@univerjs/presets';
import { belongsToOfficeUnit } from '@/lib/office-mutations';
import type { OfficeContent } from '@/lib/office-content';
import { updateUniverDocument } from '@/lib/univer-document-update';
import type { OfficeSelection } from '@/lib/document-selection';
import './univer-editor.css';

export type StreamCursor = { offset: number; label: string; color: string };

export type OfficeEditorHandle = {
  streamCursor?: (cursor: StreamCursor | null) => void;
  snapshot: (options?: { commit?: boolean }) => Promise<OfficeContent>;
  updateContent?: (content: OfficeContent, preview?: boolean) => boolean;
};

export type OfficeEditorProps = {
  initialContent: OfficeContent;
  onReady: (handle: OfficeEditorHandle | null) => void;
  onDirty: () => void;
  onError: (message: string) => void;
  onSuspend: (snapshot: OfficeContent, source: OfficeContent) => void;
  readOnly?: boolean;
  onSelection?: (selection: OfficeSelection) => void;
};

type EditorFactory = (container: HTMLDivElement) => ReturnType<typeof createUniver> & { streamCursor?: (cursor: StreamCursor | null) => void; observeSelection?: (notify: (selection: OfficeSelection) => void) => { dispose: () => void } };

function applyEditorPalette(api: ReturnType<typeof createUniver>['univerAPI'], container: HTMLDivElement) {
  const styles = getComputedStyle(container);
  const color = (token: string) => styles.getPropertyValue(token).trim();
  const theme = api.getCurrentTheme();
  // Keep the editor on a paper surface so saved document and cell colors remain legible.
  api.setTheme({
    ...theme,
    gray: {
      0: color('--sheet'),
      50: color('--graphite-50'),
      100: color('--graphite-100'),
      200: color('--graphite-200'),
      300: color('--graphite-300'),
      400: color('--graphite-400'),
      500: color('--graphite-500'),
      600: color('--graphite-600'),
      700: color('--graphite-700'),
      800: color('--graphite-800'),
      900: color('--graphite-900'),
      1000: color('--graphite-recess'),
    },
    primary: {
      50: '#eff6f3',
      100: '#dceee8',
      200: color('--sea-glass-bright'),
      300: color('--sea-glass-light'),
      400: '#77a99b',
      500: '#48796d',
      600: color('--sea-glass-ink'),
      700: color('--sea-glass-deep'),
      800: '#193b35',
      900: '#152e29',
    },
  });
}

export default function UniverEditorCore({ initialContent, onReady, onDirty, onError, onSuspend, onSelection, readOnly = false, createEditor }: OfficeEditorProps & { createEditor: EditorFactory }) {
  const container = useRef<HTMLDivElement>(null);
  const permission = useRef<((value: boolean) => Promise<void>) | null>(null);
  const currentReadOnly = useEffectEvent(() => readOnly);
  const ready = useEffectEvent(onReady);
  const dirty = useEffectEvent(onDirty);
  const reportError = useEffectEvent(onError);
  const suspend = useEffectEvent(onSuspend);
  const selected = useEffectEvent((selection: OfficeSelection) => onSelection?.(selection));
  useEffect(() => {
    if (!container.current) return;
    const mount = document.createElement('div');
    mount.style.height = '100%';
    container.current.append(mount);
    const isDoc = initialContent.kind === 'DOCUMENT';
    const { univer, univerAPI, streamCursor, observeSelection } = createEditor(mount);
    let subscription: { dispose: () => void } | undefined;
    let selectionSubscription: { dispose: () => void } | undefined;
    let applyingRemote = false;
    let previewing = false;
    let savedContent = initialContent;
    try {
      applyEditorPalette(univerAPI, mount);
      if (initialContent.kind === 'DOCUMENT') univerAPI.createDocument(structuredClone(initialContent.snapshot));
      else univerAPI.createWorkbook(structuredClone(initialContent.snapshot));
      selectionSubscription = observeSelection?.((selection) => {
        if (!applyingRemote && !previewing && !currentReadOnly()) selected(selection);
      });
      permission.current = async (value) => {
        if (value && container.current?.contains(document.activeElement)) (document.activeElement as HTMLElement)?.blur();
        if (isDoc) await univerAPI.getActiveDocument()?.getPermission().setEditable(!value);
        else univerAPI.getActiveWorkbook()?.setEditable(!value);
      };
      void permission.current(currentReadOnly()).catch(() => reportError('Could not update editor permissions. Reload this document.'));
      ready({ streamCursor, updateContent: (next, preview = false) => {
        if (!isDoc) return false;
        applyingRemote = true;
        try {
          if (preview && !previewing) savedContent = { format: 'univer', kind: 'DOCUMENT', snapshot: structuredClone(univerAPI.getActiveDocument()!.save()) };
          if (!updateUniverDocument(univerAPI, next)) return false;
          previewing = preview;
          if (!preview) savedContent = next;
          return true;
        } finally { applyingRemote = false; }
      }, snapshot: async ({ commit = true } = {}) => {
        // Unreviewed previews are never exported, saved, or retained as drafts.
        if (previewing) return structuredClone(savedContent);
        // Read at save/export time, including the latest committed cell editor value.
        if (commit) container.current?.querySelector<HTMLElement>(':focus')?.blur();
        if (isDoc) {
          const document = univerAPI.getActiveDocument();
          if (!document) throw new Error('The document editor is not ready.');
          return { format: 'univer', kind: 'DOCUMENT', snapshot: structuredClone(document.save()) };
        }
        const workbook = univerAPI.getActiveWorkbook();
        if (!workbook) throw new Error('The spreadsheet editor is not ready.');
        if (commit) await workbook.endEditingAsync(true);
        return { format: 'univer', kind: 'SPREADSHEET', snapshot: structuredClone(workbook.save()) };
      } });
      subscription = univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
        if (!applyingRemote && event.type === CommandType.MUTATION && !event.id.startsWith('formula.') && !event.options?.applyFormulaCalculationResult && belongsToOfficeUnit(event.params, initialContent.snapshot.id)) dirty();
      });
    } catch (error) {
      reportError(error instanceof Error ? error.message : 'Could not open the editor.');
    }
    return () => {
      // Retain a draft when its tab is hidden, while releasing global keyboard
      // handlers so that only the visible editor receives input.
      const document = isDoc ? univerAPI.getActiveDocument() : null;
      const workbook = !isDoc ? univerAPI.getActiveWorkbook() : null;
      if (document) suspend(previewing ? structuredClone(savedContent) : { format: 'univer', kind: 'DOCUMENT', snapshot: structuredClone(document.save()) }, initialContent);
      if (workbook) suspend({ format: 'univer', kind: 'SPREADSHEET', snapshot: structuredClone(workbook.save()) }, initialContent);
      selectionSubscription?.dispose();
      streamCursor?.(null);
      subscription?.dispose(); ready(null); mount.remove();
      permission.current = null;
      // Univer owns a separate React root. Dispose after the host's commit.
      queueMicrotask(() => univer.dispose());
    };
  }, [initialContent, createEditor]);
  useEffect(() => {
    void permission.current?.(readOnly).catch(() => reportError('Could not update editor permissions. Reload this document.'));
  }, [readOnly]);
  // Univer permissions block edits while keeping viewport scrolling available.
  return <div ref={container} className="nautilus-office-editor" aria-label={initialContent.kind === 'DOCUMENT' ? 'Word document editor' : 'Spreadsheet editor'} />;
}
