import assert from 'node:assert/strict';
import { GlobalWindow as Window } from 'happy-dom';
import type { HubTurn } from '../lib/hub-history';
const dom = new Window({ url: 'http://localhost:3000/workspace?view=Agents' });
for (const key of ['window', 'document', 'navigator', 'sessionStorage', 'Element', 'HTMLElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'ResizeObserver'] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? dom : dom[key as keyof Window] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), getComputedStyle: dom.getComputedStyle.bind(dom), IntersectionObserver: dom.IntersectionObserver });
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { SWRConfig } = await import('swr');
const requests: { path: string; body?: Record<string, unknown> }[] = [];
let savedTurn: HubTurn | undefined;
let writePrivateEvent: ((event: { delta: string } | { reset: true }) => void) | undefined;
let finishPrivateReply: ((ok: boolean) => void) | undefined;
const originalFetch = globalThis.fetch;
Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (url: string, init?: RequestInit) => {
  const path = String(url), body = init?.body ? JSON.parse(String(init.body)) : undefined;
  requests.push({ path, body });
  if (path.endsWith('/agent-hub-history')) return Response.json({ summaries: savedTurn ? [{ id: savedTurn.conversationId, agentId: savedTurn.agentId, title: savedTurn.prompt, preview: savedTurn.reply, updatedAt: savedTurn.createdAt, lastId: savedTurn.id }] : [], next: null });
  if (savedTurn && path.endsWith('/agent-hub-history/' + savedTurn.conversationId)) return Response.json({ turns: [savedTurn] });
  if (path.endsWith('/agents/agent/chat')) {
    assert.equal(body.stream, true);
    return new Response(new ReadableStream({
      start(controller) {
        const write = (event: unknown) => {
          const bytes = new TextEncoder().encode(JSON.stringify(event) + '\n');
          controller.enqueue(bytes.subarray(0, 8));
          controller.enqueue(bytes.subarray(8));
        };
        writePrivateEvent = write;
        finishPrivateReply = (ok) => {
          if (ok) {
            savedTurn = { ...body.history, agentId: 'agent', prompt: body.messages.at(-1).content, reply: 'Private answer [Launch Plan](#source-plan)', createdAt: Date.now(),
              citations: [{ id: 'citation-1', number: 1, sourceId: 'plan', sourceType: 'document', title: 'Launch Plan', url: '/room-id=planning?document=plan', scope: 'ROOM', quote: 'Launch starts Friday.', locator: 'Planning · Document body', documentVersionId: 'version-1' }] };
            write({ turn: savedTurn });
          } else write({ error: 'The agent could not complete this response. Please try again.' });
          controller.close();
        };
      },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } });
  }
  throw new Error(`Unexpected request ${path}`);
} });
const host = document.createElement('div'); document.body.append(host);
const root = createRoot(host);
async function settle() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); }); }
async function click(text: string) {
  const button = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === text);
  assert.ok(button, `Missing button ${text}`);
  await act(async () => button.click()); await settle();
}
try {
  const { AgentHub } = await import('../components/agents/agent-hub');
  const noop = () => {};
  let editingAgentId: string | undefined;
  const renderHub = async (key: string) => act(async () => root.render(createElement(SWRConfig, { key, value: { provider: () => new Map() } }, createElement(AgentHub, {
    organizationId: 'org', userId: 'user', agents: [{ id: 'agent', name: 'Scout', initials: 'Sc', role: 'Research', color: 'violet', avatarIcon: 'circle', status: 'Available', rules: [] }], rooms: [], onCreate: noop, onEdit: (id) => { editingAgentId = id; }, onCreateRoom: noop, onOpenRoom: noop,
  }))));
  await renderHub('initial');
  await settle();
  const savedChats = host.querySelector('[aria-label="Agent hub"]');
  assert.ok(savedChats, 'The saved conversation workspace opens directly');
  assert.doesNotMatch(host.textContent!, /Room tools/);
  assert.equal(host.querySelector('[aria-label="Agent hub workspace"]'), null);
  await act(async () => savedChats.querySelector<HTMLButtonElement>('button[aria-label="Customize Scout"]')!.click());
  assert.equal(editingAgentId, 'agent', 'The agent chip opens settings for the current agent');
  const savedAvatarState = () => savedChats.querySelector('.hub-identity [data-avatar-state]')?.getAttribute('data-avatar-state');
  assert.equal(savedAvatarState(), 'idle');
  await click('What can you help me with?');
  assert.equal(savedAvatarState(), 'thinking');
  const originalPrivateRequest = requests.filter(({ path }) => path.endsWith('/agents/agent/chat')).at(-1)!.body;
  await act(async () => writePrivateEvent?.({ delta: 'Unfinished reply' }));
  assert.match(savedChats.textContent!, /Unfinished reply/);
  assert.equal(savedAvatarState(), 'working');
  await act(async () => finishPrivateReply?.(false));
  assert.doesNotMatch(savedChats.textContent!, /Unfinished reply/);
  assert.equal(savedAvatarState(), 'blocked');
  assert.match(savedChats.querySelector('[role="alert"]')?.textContent ?? '', /No reply received.*Your message is still in the composer/);
  const privateDraft = savedChats.querySelector<HTMLTextAreaElement>('textarea')!;
  assert.equal(privateDraft.value, 'What can you help me with?');
  await click('Edit message');
  assert.equal(document.activeElement, privateDraft);
  const editPrivateDraft = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')!.set!.call(privateDraft, value);
    privateDraft.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await editPrivateDraft('An edited question');
  assert.doesNotMatch(savedChats.textContent!, /Retry response/);
  await editPrivateDraft('What can you help me with?');
  await click('Retry response');
  assert.deepEqual(requests.filter(({ path }) => path.endsWith('/agents/agent/chat')).at(-1)!.body, originalPrivateRequest);
  assert.equal(savedChats.querySelector('[role="alert"]'), null);
  assert.equal(savedAvatarState(), 'thinking');
  const history = savedChats.querySelector<HTMLElement>('.hub-history')!;
  let scrollHeight = 1000;
  Object.defineProperties(history, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => scrollHeight },
  });
  const scrollTo = (top: number) => {
    history.scrollTop = top;
    history.dispatchEvent(new Event('scroll'));
  };
  scrollTo(680);
  await act(async () => writePrivateEvent?.({ delta: 'Let me remember that.' }));
  assert.match(history.textContent ?? '', /Let me remember that/);
  assert.equal(history.scrollTop, scrollHeight, 'Replies follow while near the bottom');

  scrollTo(200);
  await act(async () => writePrivateEvent?.({ reset: true }));
  assert.doesNotMatch(history.textContent ?? '', /Let me remember that/);
  await act(async () => writePrivateEvent?.({ delta: 'Private' }));
  assert.match(history.textContent ?? '', /Private/);
  assert.doesNotMatch(savedChats.textContent!, /Private answer/);
  assert.equal(history.scrollTop, 200, 'New model steps keep the reader’s scroll position');

  scrollTo(700);
  scrollHeight = 1050;
  await act(async () => writePrivateEvent?.({ delta: ' answer' }));
  assert.match(savedChats.textContent!, /Private answer/);
  assert.equal(history.scrollTop, scrollHeight, 'Replies resume following after scrolling back');
  assert.equal(savedAvatarState(), 'working');
  scrollTo(200);
  await act(async () => finishPrivateReply?.(true));
  assert.equal(history.scrollTop, 200, 'Saving a reply preserves the reader’s position');
  assert.equal(savedAvatarState(), 'done');
  assert.match(savedChats.textContent!, /Private answer/);
  assert.ok(savedChats.querySelector('button[aria-label="Citation 1: Launch Plan"]'), 'Private replies render saved-document citations');
  await renderHub('reopened');
  await settle();
  assert.match(host.textContent!, /Private answer/);
  assert.equal(host.querySelector('.hub-identity > strong')?.textContent, 'Scout');
  assert.equal(host.querySelector('.hub-identity')?.children.length, 2, 'The chip contains only the portrait and name');
  assert.equal(host.querySelector('.hub-header [role="status"].sr-only')?.textContent, 'Completed');
  assert.equal(host.querySelector('.hub-identity [data-avatar-state]')?.getAttribute('data-avatar-state'), 'idle');
  console.log('Agent Hub UI checks passed: direct entry, agent settings, retry, streamed replies, scroll position, citations, and reopening saved chats.');
} finally {
  await act(async () => root.unmount());
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: originalFetch });
  await dom.happyDOM.close();
}
