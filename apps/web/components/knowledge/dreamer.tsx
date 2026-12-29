"use client";

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/auth-client';
import { knowledgeRequest, knowledgeUrl } from '@/lib/knowledge-client';
import { workspaceFetch } from '@/lib/workspace-data';

type Correction = {
  id: string; kind: string; quote: string; previousText: string; appliedAt: string; undoneAt: string | null;
  sourceRoomId: string | null; canUndo: boolean; runId: string | null;
};
type Settings = { paused: boolean; idleMinutes: number; offlineMinutes: number; maxWaitHours: number };
type Run = {
  id: string; state: string; trigger: string; startedAt: string; finishedAt: string | null;
  attempts: { number: number; outcome: string }[]; error: string | null; outcomes: string[];
  queueMs: number; tokens: number | null; modelMs: number | null;
};
type Dashboard = {
  configured: boolean; counts: Record<string, number>; retryAt?: string; last?: string; nextAt?: string; enabled: boolean; settings: Settings;
  reviewed: number; changes: number; corrections: Correction[]; runs: Run[]; next: string | null;
};

const date = (value: string) => new Date(value).toLocaleString();
const label = (value: string) => value.replaceAll('_', ' ');
function Review({ run }: { run: Run }) {
  const changes = run.outcomes.filter(item => ['add', 'update', 'correct'].includes(item)).length;
  const counts = new Map<string, number>();
  const attempts = run.attempts.length;
  for (const item of run.outcomes) counts.set(item, (counts.get(item) ?? 0) + 1);
  return <details id={run.id} className="knowledge-source text-sm">
    <summary className="cursor-pointer">
      <strong className={run.error ? 'text-destructive' : 'capitalize'}>{label(run.state)}</strong>
      {' · '}{date(run.startedAt)}{' · '}{attempts} {attempts === 1 ? 'chat' : 'chats'}
      {run.error ? ` · ${label(run.error)}` : run.state === 'completed' && (changes ? ` · ${changes} changes` : ' · No changes')}
    </summary>
    <div className="mt-3 grid gap-1 text-muted-foreground">
      <p>Triggered by {label(run.trigger)} · Attempt {run.attempts[0]?.number} · Queued for {Math.round(run.queueMs / 1000)}s</p>
      {run.finishedAt && <p>Duration {((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000).toFixed(1)}s
        {run.modelMs != null && ` · Model ${(run.modelMs / 1000).toFixed(1)}s`}{run.tokens != null && ` · ${run.tokens} tokens`}</p>}
      <p>Chat outcomes · {Array.from(new Set(run.attempts.map(item => label(item.outcome)))).join(', ')}</p>
      {!!counts.size && <p>Proposals · {Array.from(counts, ([key, count]) => `${count} ${label(key)}`).join(' · ')}</p>}
      <small className="break-all">Review {run.id}</small>
    </div>
  </details>;
}

function OriginalMessage({ organizationId, userId, id }: { organizationId: string; userId: string; id: string }) {
  const [open, setOpen] = useState(false);
  const { data, error } = useSWR(open ? [knowledgeUrl(organizationId, `/dreamer/${id}/source`), userId] : null,
    ([url]) => workspaceFetch<{ text: string; at: string }>(url), { shouldRetryOnError: false });
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer underline">Original message</summary>
    {open && (error ? <p>Message unavailable.</p> : data ? <blockquote className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words">
      <time className="block text-muted-foreground">{date(data.at)}</time>{data.text}
    </blockquote> : <p>Loading…</p>)}
  </details>;
}

export function Dreamer({ organizationId, userId }: { organizationId: string; userId: string }) {
  const [cursor, setCursor] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const { data, error, mutate } = useSWR(
    [knowledgeUrl(organizationId, '/dreamer' + (cursor ? '?cursor=' + cursor : '')), userId],
    ([url]) => workspaceFetch<Dashboard>(url),
    { refreshInterval: current => current?.counts.processing || current?.counts.pending ? 5000 : 30_000 },
  );

  async function submit(action: string, options?: Settings, undoId?: string) {
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      const result = await knowledgeRequest<{ count: number }>(organizationId, undoId ? `/dreamer/${undoId}/undo` : '/dreamer',
        'POST', undoId ? undefined : { action, ...options });
      setNotice(undoId ? 'Memory change undone.' : options ? 'Settings saved.' :
        result.count ? `${result.count} ${result.count === 1 ? 'chat' : 'chats'} queued for review.` : 'No eligible chats found.');
      setCursor('');
      await mutate();
    } catch (cause) { setFailure(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  if (error) return <div role="alert">Couldn’t load Dreamer. <Button variant="ghost" onClick={() => void mutate()}>Retry</Button></div>;
  if (!data) return <p role="status">Loading Dreamer…</p>;
  const { settings, enabled, counts, runs, corrections } = data;
  const waiting = (counts.waiting ?? 0) + (counts.pending ?? 0);
  const blocked = !data.configured || busy || settings.paused || !enabled;
  const status = !data.configured ? 'Worker unavailable' : !enabled ? 'Personal memory off' : settings.paused ? 'Paused' : counts.needs_attention ? 'Needs attention' :
    counts.processing ? 'Reviewing' : counts.retry ? 'Retry scheduled' : waiting ? 'Waiting' : 'Up to date';

  return <section aria-labelledby="dreamer-title" className="grid min-w-0 gap-5 text-sm">
    <div className="knowledge-section-title flex-wrap">
      <h2 id="dreamer-title">Dreamer</h2>
      <span className="rounded-full bg-muted px-3 py-1 font-medium">{status}</span>
    </div>
    <div className="grid gap-4 rounded-xl border p-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Object.entries({ Pending: waiting, Reviewed: data.reviewed, Changes: data.changes, 'Needs attention': counts.needs_attention ?? 0 }).map(([name, count]) =>
          <div key={name}><dt className="text-muted-foreground">{name}</dt><dd className="text-2xl font-medium tabular-nums">{count}</dd></div>)}
      </dl>
      <div className="text-muted-foreground">
        <p>{data.last ? 'Last successful review · ' + date(data.last) : 'No successful reviews recorded yet.'}</p>
        {!data.configured ? <p>Reviews are queued until the Dreamer worker is connected.</p> : !enabled ? <p>Enable personal memory to review private chats.</p> : !settings.paused && <>
          <p>Reviews start after {settings.idleMinutes} minutes idle or {settings.offlineMinutes} minutes offline, with a maximum wait of {settings.maxWaitHours} hours.</p>
          {data.nextAt && <p>Next check · {date(data.nextAt)}</p>}
        </>}
        {!!counts.retry && <p>Waiting for retry · {counts.retry}{data.retryAt && ' · ' + date(data.retryAt)}</p>}
        {!!counts.needs_attention && <p>Automatic retries stopped for {counts.needs_attention} chats. Check the review history before retrying.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={blocked || !waiting} onClick={() => void submit('now')}>Dream now</Button>
        <Button variant="outline" disabled={busy} onClick={() => void submit('settings', { ...settings, paused: !settings.paused })}>{settings.paused ? 'Resume' : 'Pause'}</Button>
        {!!(counts.retry || counts.needs_attention) && <Button variant="outline" disabled={blocked} onClick={() => void submit('retry')}>Retry failed</Button>}
        <Button variant="ghost" disabled={blocked} onClick={() => void submit('recover')}>Review missed chats</Button>
      </div>
      <details>
        <summary className="cursor-pointer font-medium">Review settings</summary>
        <form className="mt-3 flex flex-wrap items-end gap-3" key={JSON.stringify(settings)} onSubmit={event => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          void submit('settings', { paused: settings.paused, idleMinutes: Number(values.get('idleMinutes')),
            offlineMinutes: Number(values.get('offlineMinutes')), maxWaitHours: Number(values.get('maxWaitHours')) });
        }}>
          {([['idleMinutes', 'Idle minutes', 240], ['offlineMinutes', 'Offline minutes', 240], ['maxWaitHours', 'Max wait in hours', 168]] as const)
            .map(([name, title, max]) => <label key={name} className="grid gap-1">{title}
              <input className="h-8 w-28 rounded-md border bg-background px-2" type="number" name={name} required min={1} max={max} defaultValue={settings[name]} />
            </label>)}
          <Button type="submit" disabled={busy}>Save settings</Button>
        </form>
        <p className="mt-3 text-muted-foreground">Dream now skips the idle wait. Review missed chats finds up to 250 older messages and schedules them using your normal settings.</p>
      </details>
      {notice && <p role="status">{notice}</p>}
      {failure && <p role="alert" className="text-destructive">{failure}</p>}
    </div>
    <h3 className="font-semibold">Review history</h3>
    {runs.length ? <div className="knowledge-source-list">{runs.map(run => <Review key={run.id} run={run} />)}</div>
      : <p className="text-muted-foreground">Completed reviews, skipped chats and failed attempts will appear here.</p>}
    <div className="flex gap-2">
      {cursor && <Button variant="outline" onClick={() => setCursor('')}>Latest reviews</Button>}
      {data.next && <Button variant="outline" onClick={() => setCursor(data.next ?? '')}>Older reviews</Button>}
    </div>
    <h3 className="font-semibold">Recent memory changes</h3>
    {!corrections.length && <p className="text-muted-foreground">No memory changes yet.</p>}
    <div className="knowledge-source-list">{corrections.map(item => <article key={item.id} className="knowledge-source grid gap-3">
      <p><strong>{item.kind === 'add' ? 'Added' : item.kind === 'update' ? 'Updated' : 'Corrected'}</strong> · {date(item.appliedAt)} {item.undoneAt && '· Undone'}</p>
      {!item.undoneAt && <p className="text-muted-foreground">{item.kind === 'add' ? 'A new preference or fact was found in your message.' :
        item.kind === 'update' ? 'Your message added detail to an existing memory.' : 'Your message contradicted an earlier memory.'}</p>}
      {item.previousText && <p className="whitespace-pre-wrap break-words"><strong>Previous memory</strong> {item.previousText}</p>}
      {item.quote && <div><strong>Memory and exact evidence</strong><blockquote className="whitespace-pre-wrap break-words border-l-2 pl-3">{item.quote}</blockquote></div>}
      {item.quote && <OriginalMessage organizationId={organizationId} userId={userId} id={item.id} />}
      {item.runId && <small className="break-all text-muted-foreground">Review {item.runId}</small>}
      <div className="flex flex-wrap items-center gap-3">
        {item.sourceRoomId && <Link className="underline" href={`/room-id=${encodeURIComponent(item.sourceRoomId)}`}>Open source room</Link>}
        {item.canUndo && <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit('undo', undefined, item.id)}>Undo change</Button>}
      </div>
    </article>)}</div>
  </section>;
}
