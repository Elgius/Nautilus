"use client";

import { useState } from 'react';
import Link from 'next/link';
import useSWRInfinite from 'swr/infinite';
import { Bookmark } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/auth-client';
import { knowledgeRequest, knowledgeUrl, type PersonalMemoryPage } from '@/lib/knowledge-client';
import { workspaceFetch } from '@/lib/workspace-data';

export function PersonalMemory({ organizationId, userId }: { organizationId: string; userId: string }) {
  const { data, error, mutate, size, setSize, isValidating } = useSWRInfinite<PersonalMemoryPage>(
    (index, previous) => index && !previous?.nextCursor ? null : [
      knowledgeUrl(organizationId, '/memories' + (previous?.nextCursor ? `?cursor=${encodeURIComponent(previous.nextCursor)}` : '')), userId,
    ] as const,
    ([url]: readonly [string, string]) => workspaceFetch<PersonalMemoryPage>(url),
    { refreshInterval: 15_000 },
  );
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationError, setOperationError] = useState('');
  const memories = data?.flatMap((page) => page.memories) ?? [];
  const enabled = data?.[0]?.enabled;

  async function change(path: string, method: string, body?: unknown) {
    setBusy(true);
    setOperationError('');
    try {
      await knowledgeRequest(organizationId, '/memories' + path, method, body);
      await mutate();
      setEditing(null);
      setForgetting(null);
    } catch (cause) { setOperationError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="knowledge-memory-title" className="knowledge-memory">
    <header className="knowledge-memory-header">
      <span className="knowledge-emblem"><Bookmark size={19} aria-hidden="true" /></span>
      <h2 id="knowledge-memory-title">Personal memory</h2>
      <p>Agents recall relevant preferences and corrections in private chats in this workspace.</p>
    </header>
    {(error || operationError) && <div role="alert" className="knowledge-feedback text-destructive">
      {operationError || error.message}
      {error && <Button variant="ghost" size="sm" onClick={() => void mutate()}>Retry memories</Button>}
    </div>}
    {!data && !error && <p role="status" className="knowledge-memory-empty">Loading memories…</p>}
    {data && !memories.length && <p className="knowledge-memory-empty">No saved memories yet.</p>}
    {memories.map((memory) => <article key={memory.id} className="knowledge-memory-entry">
      {editing === memory.id ? <form className="grid gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) void change('/' + memory.id, 'PATCH', { text: draft.trim() });
      }}>
        <label className="text-sm font-medium" htmlFor={`memory-${memory.id}`}>Correct memory</label>
        <textarea id={`memory-${memory.id}`} value={draft} maxLength={600} onChange={(event) => setDraft(event.target.value)}
          className="min-h-20 rounded-md border bg-background p-2 text-sm" />
        <div className="flex gap-2">
          <Button size="sm" disabled={busy || !draft.trim()}>Save correction</Button>
          <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
        </div>
      </form> : <p className="whitespace-pre-wrap break-words text-sm">{memory.text}</p>}
      {memory.quote && <details className="knowledge-memory-evidence">
        <summary className="cursor-pointer">Source evidence</summary>
        <blockquote className="mt-2 whitespace-pre-wrap break-words border-l-2 pl-3">{memory.quote}</blockquote>
        {memory.sourceRoomId && <Link className="mt-2 inline-block underline" href={`/room-id=${encodeURIComponent(memory.sourceRoomId)}`}>Open source room</Link>}
      </details>}
      {editing !== memory.id && <div className="flex flex-wrap gap-2">
        {forgetting === memory.id ? <>
          <span className="self-center text-sm">Forget this memory?</span>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void change('/' + memory.id, 'DELETE')}>Forget memory</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setForgetting(null)}>Cancel</Button>
        </> : <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDraft(memory.text); setEditing(memory.id); setForgetting(null); }}>Correct</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setForgetting(memory.id); setEditing(null); }}>Forget</Button>
        </>}
      </div>}
    </article>)}
    {data?.at(-1)?.nextCursor && <Button variant="outline" className="knowledge-control justify-self-start" disabled={isValidating} onClick={() => void setSize(size + 1)}>Load more memories</Button>}
    {enabled !== undefined && <div className="knowledge-memory-controls">
      <p role="status"><span aria-hidden="true" data-enabled={enabled} />{enabled ? 'Auto memory is on' : 'Auto memory is off'}</p>
      <Button variant="outline" size="sm" className="knowledge-control" disabled={busy} onClick={() => void change('', 'PATCH', { enabled: !enabled })}>
        {enabled ? 'Pause auto memory' : 'Enable auto memory'}
      </Button>
    </div>}
  </section>;
}
