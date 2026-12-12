"use client";

import { useState } from 'react';
import Link from 'next/link';
import useSWRInfinite from 'swr/infinite';
import { ArrowUpRight, BookOpen, ChevronDown, FileText, LockKeyhole, MessageSquare, Plus, RefreshCw, Trash2, Moon, Users } from 'lucide-react';
import { Dreamer } from './dreamer';
import { PersonalMemory } from './personal-memory';
import { Button } from '@/components/ui/button';
import { useWorkspaceSession } from '@/components/auth/workspace-session';
import { canManageOrganization } from '@/lib/auth-types';
import { errorMessage } from '@/lib/auth-client';
import { workspaceFetch } from '@/lib/workspace-data';
import { roomRequest } from '@/lib/room-client';
import { knowledgeRequest, knowledgeUrl, type KnowledgePage, type KnowledgeScope, type KnowledgeSource, type KnowledgeRevision } from '@/lib/knowledge-client';

function SourceHistory({ organizationId, scope, source }: { organizationId: string; scope: KnowledgeScope; source: KnowledgeSource }) {
  const [open, setOpen] = useState(false), [error, setError] = useState('');
  const { data, error: loadError, size, setSize, mutate } = useSWRInfinite<{ revisions: KnowledgeRevision[]; nextCursor: number | null }>(
    (_index, previous) => !open || (previous && !previous.nextCursor) ? null : knowledgeUrl(organizationId, `/sources/${source.id}/history?scope=${scope}${previous?.nextCursor ? `&before=${previous.nextCursor}` : ''}`), workspaceFetch,
  );
  async function openVersion(versionId: string) {
    try {
      setError('');
      const { url } = await roomRequest<{ url: string }>(organizationId, `/${source.roomId}/documents/${source.documentId}/versions/${versionId}/url`);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (error) { setError(errorMessage(error)); }
  }
  return <div className="knowledge-history">
    <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronDown aria-hidden="true" />{open ? 'Hide evidence and history' : 'Evidence and history'}
    </Button>
    {open && <div className="grid gap-4 pt-3">
      {!data && !loadError && <p role="status">Loading history…</p>}
      {loadError && <div role="alert">Couldn’t load history. <Button variant="ghost" onClick={() => void mutate()}>Retry</Button></div>}
      {data?.flatMap((page) => page.revisions).map((revision) => <details key={revision.id} className="knowledge-revision" open={revision.revision === source.entry?.revision}>
        <summary className="cursor-pointer text-sm font-medium">Revision {revision.revision} <time dateTime={revision.createdAt}>{new Date(revision.createdAt).toLocaleString()}</time></summary>
        <p className="my-3 whitespace-pre-wrap text-sm">{revision.body}</p>
        <ul className="grid gap-2 text-xs text-muted-foreground">{revision.citations.map((citation) => <li key={citation.id}>
          <span>{citation.locator}</span>
          {citation.quote && <blockquote className="mt-1 border-l-2 pl-3 text-foreground">{citation.quote}</blockquote>}
          {citation.documentVersionId && <Button variant="link" size="sm" onClick={() => void openVersion(citation.documentVersionId!)}>Open cited version</Button>}
          {citation.messageHash && <span className="block break-all">Message fingerprint: {citation.messageHash}</span>}
        </li>)}</ul>
      </details>)}
      {data?.at(-1)?.nextCursor && <Button variant="outline" size="sm" onClick={() => void setSize(size + 1)}>Older revisions</Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>}
  </div>;
}

function KnowledgeBucket({ organizationId, userId, scope, canManage }: { organizationId: string; userId: string; scope: KnowledgeScope; canManage: boolean }) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [actionError, setActionError] = useState('');
  const { data, error, size, setSize, mutate, isValidating } = useSWRInfinite<KnowledgePage>(
    (_index, previous) => previous && !previous.nextCursor ? null : [knowledgeUrl(organizationId, `?scope=${scope}${previous?.nextCursor ? `&cursor=${previous.nextCursor}` : ''}`), userId] as const,
    ([url]: readonly [string, string]) => workspaceFetch<KnowledgePage>(url), { refreshInterval: 15_000, revalidateOnFocus: true },
  );
  const base = data?.[0].base, sources = data?.flatMap((page) => page.sources) ?? [];
  async function action(path: string, method: string, body?: unknown, success = 'Tag removed. Its findings are no longer available.') {
    setBusy(true); setActionError(''); setNotice('');
    try { await knowledgeRequest(organizationId, path, method, body); await mutate(); setNotice(success); }
    catch (error) { setActionError(errorMessage(error)); }
    finally { setBusy(false); }
  }
  const hasMore = Boolean(data?.at(-1)?.nextCursor);
  return <section className="knowledge-bucket" aria-labelledby="knowledge-sources-title">
    <div className="knowledge-section-title">
      <div>
        <h2 id="knowledge-sources-title">Tagged sources</h2>
        {data && <p>{sources.length}{hasMore ? '+' : ''} {sources.length === 1 && !hasMore ? 'source' : 'sources'}</p>}
      </div>
      {base && <Button variant="outline" className="knowledge-control" disabled={busy || !base.enabled} onClick={() => void action('/refresh', 'POST', { scope }, 'Refresh queued. Tagged sources will be checked shortly.')}>
        <RefreshCw aria-hidden="true" />Refresh now
      </Button>}
    </div>
    {notice && <p role="status" className="knowledge-feedback">{notice}</p>}
    {(error || actionError) && <div role="alert" className="knowledge-feedback text-destructive">{actionError || error.message} {error && <Button variant="ghost" size="sm" onClick={() => void mutate()}>Retry</Button>}</div>}
    {!data && !error && <p role="status" className="knowledge-empty text-sm">Loading knowledge…</p>}
    {data && !sources.length && <div className="knowledge-empty">
      <span className="knowledge-emblem"><BookOpen size={23} aria-hidden="true" /></span>
      <h3>No tagged sources yet</h3>
      <p>Open a room and choose <strong>Knowledge</strong> on a saved document or message to add it here.</p>
      <Link className="knowledge-source-link knowledge-browse" href="/workspace?view=Rooms">Browse rooms<ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>}
    {sources.length > 0 && <div className="knowledge-source-list">{sources.map((source) => <article key={source.id} className="knowledge-source">
      <div className="knowledge-source-row">
        <div className="knowledge-source-heading">
          <span className="knowledge-emblem">
            {source.messageId ? <MessageSquare size={18} aria-hidden="true" /> : <FileText size={18} aria-hidden="true" />}
          </span>
          <div className="knowledge-source-summary">
            <h3>{source.title}</h3>
            <p>{source.messageId ? 'Room message' : 'Document'}</p>
          </div>
        </div>
        <div className="knowledge-actions">
          {source.available && <Link className="knowledge-source-link" href={`/room-id=${encodeURIComponent(source.roomId)}${source.messageId ? `#message-${source.messageId}` : ''}`}>Open source room<ArrowUpRight size={15} aria-hidden="true" /></Link>}
          {source.canRemove && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${source.title} from Knowledge`} disabled={busy} onClick={() => void action(`/sources/${source.id}?scope=${scope}`, 'DELETE')}><Trash2 size={15} /></Button>}
        </div>
      </div>
      <p className="knowledge-source-status">
        {source.entry ? <>Updated <time dateTime={source.entry.updatedAt}>{new Date(source.entry.updatedAt).toLocaleString()}</time></> : source.run?.status === 'pending' || source.run?.status === 'running' ? `Processing (${source.run.nextChunk} sections checked)` : source.lastError ? 'Source check failed' : 'Awaiting source check'}
      </p>
      {source.lastError && <p role="alert" className="mt-3 text-sm text-destructive">{source.lastError}</p>}
      {source.entry && <p className="knowledge-finding">{source.entry.body}</p>}
      {source.available && source.entry && <SourceHistory organizationId={organizationId} scope={scope} source={source} />}
    </article>)}</div>}
    {hasMore && <Button variant="outline" className="knowledge-control justify-self-start" disabled={isValidating} onClick={() => void setSize(size + 1)}>Load more sources</Button>}
    {base && <div className="knowledge-checks">
      <p><span aria-hidden="true" data-enabled={base.enabled} />{base.enabled ? 'Knowledge checks are active' : 'Knowledge checks are paused'}</p>
      {canManage && <Button variant="ghost" size="sm" className="knowledge-control" disabled={busy} onClick={() => void action('', 'PATCH', { scope, enabled: !base.enabled }, base.enabled ? 'Knowledge checks paused.' : 'Knowledge checks resumed.')}>{base.enabled ? 'Pause knowledge checks' : 'Resume knowledge checks'}</Button>}
    </div>}
  </section>;
}

export function KnowledgeBase({ organizationId, onCreateRoom }: { organizationId: string; onCreateRoom?: () => void }) {
  const { session } = useWorkspaceSession();
  const [scope, setScope] = useState<KnowledgeScope | 'DREAMER'>('PERSONAL');
  const admin = canManageOrganization(session.memberships.find((m) => m.organizationId === organizationId)?.role);
  const personal = scope === 'PERSONAL';
  const dreamer = scope === 'DREAMER';
  return <section className="knowledge-library" aria-labelledby="knowledge-title">
    <header className="knowledge-header">
      <div className="knowledge-intro">
        <div>
          <h1 id="knowledge-title">Knowledge</h1>
          <p>Findings from tagged documents and room messages.</p>
        </div>
        {onCreateRoom && <Button variant="outline" className="knowledge-create" onClick={onCreateRoom}><Plus aria-hidden="true" />Create room</Button>}
      </div>
      <div className="knowledge-scope" role="group" aria-label="Knowledge bucket">
        <Button variant="ghost" aria-pressed={personal} onClick={() => setScope('PERSONAL')}><LockKeyhole aria-hidden="true" />Personal</Button>
        <Button variant="ghost" aria-pressed={scope === 'ORGANIZATION'} onClick={() => setScope('ORGANIZATION')}><Users aria-hidden="true" />Organization</Button>
        <Button variant="ghost" aria-pressed={dreamer} onClick={() => setScope('DREAMER')}><Moon aria-hidden="true" />Dreamer</Button>
      </div>
    </header>
    <div className="knowledge-index">
      <p className="knowledge-visibility" role="status">
        {personal || dreamer ? <LockKeyhole size={14} aria-hidden="true" /> : <Users size={14} aria-hidden="true" />}
        {personal || dreamer ? 'Visible only to you' : 'Shared with your organization'}
      </p>
      {dreamer ? <Dreamer key={`${organizationId}:${session.user.id}`} organizationId={organizationId} userId={session.user.id} /> : <div className="knowledge-columns" data-personal={personal}>
        <KnowledgeBucket key={`${organizationId}:${session.user.id}:${scope}`} organizationId={organizationId} userId={session.user.id} scope={scope} canManage={personal || admin} />
        {personal && <PersonalMemory key={`${organizationId}:${session.user.id}`} organizationId={organizationId} userId={session.user.id} />}
      </div>}
    </div>
  </section>;
}
