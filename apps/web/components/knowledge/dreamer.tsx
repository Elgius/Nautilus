"use client";

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/auth-client';
import { knowledgeRequest, knowledgeUrl } from '@/lib/knowledge-client';
import { workspaceFetch } from '@/lib/workspace-data';

type Correction = {
  id: string; quote: string; previousText: string; appliedAt: string; undoneAt: string | null;
  sourceRoomId: string | null; canUndo: boolean;
};

export function Dreamer({ organizationId, userId }: { organizationId: string; userId: string }) {
  const key = [knowledgeUrl(organizationId, '/dreamer'), userId] as const;
  const { data, error, mutate } = useSWR(
    key, ([url]) => workspaceFetch<{ corrections: Correction[] }>(url),
  );
  const [undoing, setUndoing] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');

  async function undo(id: string) {
    setUndoing(id);
    setActionError('');
    try {
      await knowledgeRequest(organizationId, `/dreamer/${id}/undo`, 'POST');
      await mutate();
    } catch (cause) { setActionError(errorMessage(cause)); }
    finally { setUndoing(null); }
  }

  return <section aria-labelledby="dreamer-title" className="grid gap-4">
    <div className="knowledge-section-title"><h2 id="dreamer-title">Dreamer corrections</h2></div>
    <p className="text-sm text-muted-foreground">After you’ve been offline for 30 minutes, Dreamer reviews completed private chats for explicit corrections to your memories.</p>
    {error && <div role="alert" className="text-sm text-destructive">Couldn’t load corrections. <Button variant="ghost" onClick={() => void mutate()}>Retry</Button></div>}
    {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
    {!error && !data && <p role="status" className="text-sm">Loading corrections…</p>}
    {data?.corrections.length === 0 && <p className="text-sm text-muted-foreground">No corrections yet.</p>}
    {data?.corrections.map((item) => <article key={item.id} className="knowledge-source grid gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <time dateTime={item.appliedAt}>{new Date(item.appliedAt).toLocaleString()}</time>
        {item.undoneAt && <span className="text-muted-foreground">Undone</span>}
      </div>
      <p className="whitespace-pre-wrap break-words"><strong>Previous memory</strong> {item.previousText}</p>
      <div><strong>Your correction</strong><blockquote className="whitespace-pre-wrap break-words border-l-2 pl-3">{item.quote}</blockquote></div>
      <div className="flex flex-wrap items-center gap-3">
        {item.sourceRoomId && <Link className="underline" href={`/room-id=${encodeURIComponent(item.sourceRoomId)}`}>Open source room</Link>}
        {item.canUndo && <Button size="sm" variant="outline" disabled={undoing !== null} onClick={() => void undo(item.id)}>
          {undoing === item.id ? 'Undoing…' : 'Undo correction'}
        </Button>}
      </div>
    </article>)}
  </section>;
}
