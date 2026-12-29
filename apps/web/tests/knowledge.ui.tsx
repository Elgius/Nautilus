// Run independently so DOM globals do not affect other tests.
import assert from 'node:assert/strict';
import { GlobalWindow as Window } from 'happy-dom';
import type { WorkspaceSession } from '../lib/auth-types';
import type { KnowledgeScope, KnowledgePage } from '../lib/knowledge-client';
const dom = new Window({ url: 'http://localhost:3000' });
for (const key of ['window', 'document', 'navigator', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'ResizeObserver'] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key as keyof Window] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), getComputedStyle: dom.getComputedStyle.bind(dom) });
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SWRConfig } = await import('swr');
const { WorkspaceSessionProvider } = await import('../components/auth/workspace-session');
const { KnowledgeBase } = await import('../components/knowledge/knowledge-base');
const { KnowledgeSourceTag } = await import('../components/knowledge/source-tag');
const originalFetch = globalThis.fetch;
const requests: { path: string; method: string; body?: Record<string, unknown> }[] = [];
const states = new Map<KnowledgeScope, KnowledgePage>();
for (const scope of ['PERSONAL', 'ORGANIZATION'] as const) states.set(scope, {
  base: { id: scope, enabled: true }, nextCursor: null,
  sources: [{ id: `${scope}-source`, roomId: 'room', documentId: 'document', messageId: null, title: `${scope} source`, available: true, taggedAt: '2026-11-12T14:00:00Z', canRemove: true, lastError: null, run: null,
    entry: { id: scope, title: `${scope} source`, body: scope === 'PERSONAL' ? 'PRIVATE FINDING' : 'TEAM FINDING', revision: 1, updatedAt: '2026-11-12T14:00:00Z' } }],
});
let memoryEnabled = true;
let memories = [{ id: 'memory', text: 'Use ISO dates', quote: 'Always use ISO dates', sourceRoomId: 'room' }];
const dreamerCorrection = {
  id: 'dream-correction', quote: 'From now on, use DD/MM/YYYY.', previousText: 'Use ISO dates.',
  appliedAt: '2026-11-29T10:00:00Z', undoneAt: null as string | null, sourceRoomId: 'room', canUndo: true,
};
Object.assign(globalThis, { fetch: async (input: string, init?: RequestInit) => {
  const url = new URL(String(input), dom.location.origin), method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  requests.push({ path: url.pathname + url.search, method, body });
  const scope = (body?.scope ?? url.searchParams.get('scope')) as KnowledgeScope;
  if (url.pathname === '/api/dreamer/presence') return new Response(null, { status: 204 });
  if (url.pathname.endsWith('/dreamer')) return method === 'POST' ? Response.json({ count: 1 }) : Response.json({
    configured: true, corrections: [dreamerCorrection], counts: { pending: 1, retry: 1 }, enabled: true,
    settings: { paused: false, idleMinutes: 15, offlineMinutes: 5, maxWaitHours: 24 },
    reviewed: 2, changes: 1, runs: [{ id: 'review', state: 'completed', trigger: 'idle', startedAt: dreamerCorrection.appliedAt,
      attempts: [{ number: 1, outcome: 'completed' }], outcomes: [], queueMs: 0 }],
  });
  if (method === 'POST' && url.pathname.endsWith('/dreamer/dream-correction/undo')) {
    dreamerCorrection.undoneAt = '2026-11-29T11:00:00Z';
    dreamerCorrection.canUndo = false;
    return Response.json({ undone: true });
  }
  if (method === 'GET' && url.pathname.endsWith('/history')) return Response.json({ revisions: [{ id: 'revision', revision: 1, title: 'Evidence', body: 'Saved report', createdAt: '2026-11-12T14:00:00Z', citations: [{ id: 'citation', locator: 'Document body; UTF-16 0–20', documentVersionId: 'version', messageHash: null }] }], nextCursor: null });
  if (method === 'POST' && url.pathname.endsWith('/sources')) return Response.json({ source: { id: 'tag' } }, { status: 201 });
  if (url.pathname.endsWith('/memories')) {
    if (method === 'PATCH') { memoryEnabled = body.enabled; return Response.json({ enabled: memoryEnabled }); }
    return Response.json({ enabled: memoryEnabled, memories, nextCursor: null });
  }
  if (url.pathname.endsWith('/memories/memory') && method === 'DELETE') {
    memories = [];
    return Response.json({ removed: true });
  }
  if (method === 'POST' && url.pathname.endsWith('/refresh')) return Response.json({ queued: true });
  if (method === 'PATCH') { states.get(scope)!.base.enabled = body.enabled; return Response.json({ base: states.get(scope)!.base }); }
  if (method === 'DELETE') { states.get(scope)!.sources = []; return Response.json({ removed: true }); }
  return Response.json(states.get(scope));
} });
const session = { user: { id: 'user', name: 'User' }, activeOrganization: { id: 'org', name: 'Org' }, memberships: [{ organizationId: 'org', role: 'owner' }] } as WorkspaceSession;
const container = document.createElement('div'); document.body.append(container);
const root = createRoot(container);
let renderKey = 0;
async function renderKnowledge(initialSession = session) {
  await act(async () => {
    root.render(createElement(SWRConfig, { key: ++renderKey, value: { provider: () => new Map(), dedupingInterval: 0 } }, createElement(WorkspaceSessionProvider, { initialSession, children: createElement(KnowledgeBase, { organizationId: 'org' }) })));
    await new Promise((r) => setTimeout(r, 20));
  });
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === text || b.getAttribute('aria-label') === text);
  assert.ok(button, `Missing button ${text}`);
  await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
}
try {
  await renderKnowledge();
  assert.match(container.textContent!, /Use ISO dates/);
  await click('Pause auto memory');
  assert.equal(memoryEnabled, false);
  await click('Enable auto memory');
  assert.equal(memoryEnabled, true);
  await click('Forget');
  await click('Forget memory');
  assert.doesNotMatch(container.textContent!, /Use ISO dates/);
  assert.match(container.textContent!, /PRIVATE FINDING/);
  await click('Dreamer');
  assert.match(container.textContent!, /Review history/);
  assert.match(container.textContent!, /No changes/);
  for (const [button, action] of [['Dream now', 'now'], ['Retry failed', 'retry'], ['Pause', 'settings'], ['Review missed chats', 'recover']]) {
    await click(button);
    assert.ok(requests.some(request => request.method === 'POST' && request.body?.action === action));
  }
  assert.match(container.textContent!, /From now on, use DD\/MM\/YYYY/);
  await click('Undo change');
  assert.match(container.textContent!, /Undone/);
  await click('Organization');
  assert.match(container.textContent!, /TEAM FINDING/);
  assert.doesNotMatch(container.textContent!, /PRIVATE FINDING/);
  await click('Evidence and history');
  assert.match(container.textContent!, /UTF-16 0–20/);
  assert.doesNotMatch(container.textContent!, /Personal memory/);
  const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove ORGANIZATION source from Knowledge"]')!;
  await act(async () => { remove.click(); await new Promise((r) => setTimeout(r, 20)); });
  assert.doesNotMatch(container.textContent!, /TEAM FINDING/);
  assert.match(container.textContent!, /No tagged sources yet/);

  // Existing paused buckets remain recoverable.
  for (const state of states.values()) state.base.enabled = false;
  await renderKnowledge();
  assert.match(container.textContent!, /Knowledge checks are paused/);
  assert.equal([...container.querySelectorAll('button')].find(b => b.textContent === 'Refresh now')!.disabled, true);
  await click('Resume knowledge checks');
  assert.ok(requests.some(r => r.method === 'PATCH' && r.path.endsWith('/knowledge') && r.body?.scope === 'PERSONAL' && r.body.enabled === true));
  assert.match(container.textContent!, /Knowledge checks resumed/);
  assert.equal(states.get('ORGANIZATION')!.base.enabled, false);
  await click('Refresh now');
  assert.ok(requests.some(r => r.method === 'POST' && r.path.endsWith('/refresh') && r.body?.scope === 'PERSONAL'));
  assert.match(container.textContent!, /Refresh queued/);
  await click('Pause knowledge checks');
  assert.equal(states.get('PERSONAL')!.base.enabled, false);
  assert.match(container.textContent!, /Knowledge checks paused/);

  await renderKnowledge({ ...session, memberships: [{ organizationId: 'org', role: 'member' }] } as WorkspaceSession);
  assert.ok([...container.querySelectorAll('button')].some(b => b.textContent === 'Resume knowledge checks'));
  await click('Organization');
  assert.ok(![...container.querySelectorAll('button')].some(b => b.textContent === 'Resume knowledge checks'));
  await renderKnowledge();
  await click('Organization');
  await click('Resume knowledge checks');
  assert.ok(requests.some(r => r.method === 'PATCH' && r.path.endsWith('/knowledge') && r.body?.scope === 'ORGANIZATION' && r.body.enabled === true));

  await act(async () => { root.render(createElement(KnowledgeSourceTag, { organizationId: 'org', roomId: 'room', messageId: 'message' })); });
  await click('Knowledge');
  assert.match(document.body.textContent!, /Other messages and linked documents are excluded/);
  await click('Tag for Personal Knowledge');
  assert.ok(requests.some((r) => r.path.endsWith('/sources') && r.body?.messageId === 'message' && r.body.scope === 'PERSONAL' && !('documentId' in r.body)));
  console.log('Knowledge UI passed: personal memory, separate buckets, event refresh, permissions, evidence, removal, and explicit message tagging.');
} finally {
  await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  await dom.happyDOM.close();
}
