"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSWRConfig } from "swr";
import { ArrowUp, ArrowUpRight, Bot, CircleAlert, Ghost, Hash, MessageCircle, Plus, RotateCcw, Search, Settings2, X } from "lucide-react";
import { Message as ChatMessage } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { hubFetch, hubHistoryPath, HubSessionChanged, hubUnreadKey, importHubHistory, readHubReply, type HubPage, type HubSummary, type HubTurn } from "@/lib/hub-history";
import { AgentPortrait } from "./agent-portrait";
import { useRunAvatarState } from "./use-run-avatar-state";
import { Button } from "@/components/ui/button";
import type { Agent } from "@/lib/agent-data";
import type { Room } from "@/lib/room-data";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AgentReply } from "@/components/room/private-agent-conversation";
import "./agent-hub.css";

type Message = { role: "user" | "assistant"; content: string; citations?: HubTurn["citations"] };
type Thread = { retry?: { prompt: string; id: string }; draft: string; pending: string; partialReply: string; error: { detail: string; retryable: boolean } | null; completed?: boolean };
const empty: Thread = { draft: "", pending: "", partialReply: "", error: null };
const genericReplyError = "The agent could not complete this response. Please try again.";
const followReplyDistance = 64;

type HubProps = {
  userId: string; organizationId: string; agents: Agent[]; rooms: Room[]; onCreate: () => void;
  onEdit: (id: string) => void; onCreateRoom: (id: string) => void; onOpenRoom: (room: Room) => void;
};

export function AgentHub(props: HubProps) {
  const [changed, setChanged] = useState(false);
  const onSessionChanged = useCallback(() => setChanged(true), []);
  if (changed) return <section role="alert">Your session changed. <Button onClick={() => window.location.reload()}>Reload workspace</Button></section>;
  return <div className="agent-hub-frame">
    <HubWorkspace {...props} onSessionChanged={onSessionChanged} />
  </div>;
}

function HubWorkspace({ userId, organizationId, agents, rooms, onCreate, onEdit, onCreateRoom, onOpenRoom, onSessionChanged }: HubProps & { onSessionChanged: () => void }) {
  const { mutate } = useSWRConfig();
  const refreshUnread = useCallback(() => { void mutate(hubUnreadKey(organizationId, userId)); }, [mutate, organizationId, userId]);
  const [selected, setSelected] = useState("");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [threads, setThreads] = useState<Record<string, Thread>>({});
  const requests = useRef(new Map<string, AbortController>());
  const scroll = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [reload, setReload] = useState(0);
  const [summaries, setSummaries] = useState<HubSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [choices, setChoices] = useState<Record<string, string | null>>({});
  const [transcript, setTranscript] = useState<{ id: string; lastId: string; turns: HubTurn[] } | null>(null);
  const agent = agents.find((item) => item.id === selected) ?? agents[0];
  const url = hubHistoryPath(organizationId);
  // Pin the initial selection once, including an empty conversation for a new agent.
  if (historyReady && agent && choices[agent.id] === undefined) {
    setChoices({ ...choices, [agent.id]: summaries.find((item) => item.agentId === agent.id)?.id ?? null });
  }
  const conversationId = choices[agent?.id];
  const summary = summaries.find((item) => item.id === conversationId);
  const lastId = summary?.lastId;
  const turns = transcript?.id === conversationId ? transcript?.turns ?? [] : [];
  const transcriptReady = !summary || (transcript?.id === conversationId && transcript?.lastId === lastId);
  const thread = threads[conversationId ?? agent?.id] ?? empty;
  const composerDisabled = !!thread.pending || !historyReady || !transcriptReady;
  const canRetry = thread.error?.retryable && thread.retry?.prompt === thread.draft.trim();
  const runState = thread.partialReply ? 'working' : thread.pending ? 'thinking' : thread.error ? 'blocked' : thread.completed ? 'done' : 'idle';
  const avatarState = useRunAvatarState(runState, conversationId ?? agent?.id);
  const statusLabel = { thinking: 'Thinking…', working: 'Writing reply…', blocked: 'Blocked', done: 'Completed', idle: turns.length ? 'Completed' : '' }[runState];
  const messages: Message[] = turns.flatMap((turn) => [{ role: "user", content: turn.prompt }, { role: "assistant", content: turn.reply, citations: turn.citations }]);
  if (thread.pending) messages.push({ role: "user", content: thread.pending });
  if (thread.partialReply) messages.push({ role: "assistant", content: thread.partialReply });

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const warning = after ? "" : await importHubHistory(url, userId, organizationId, controller.signal);
        const response = await hubFetch(url + (after ? `?after=${encodeURIComponent(after)}` : ""), userId, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const page: HubPage = await response.json();
        if (controller.signal.aborted) return;
        setSummaries((previous) => {
          const items = new Map(previous.map((item) => [item.id, item]));
          for (const item of page.summaries) {
            if ((items.get(item.id)?.updatedAt ?? 0) <= item.updatedAt) items.set(item.id, item);
          }
          return [...items.values()].sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id));
        });
        setNext(page.next);
        setStorageError(warning);
        setHistoryReady(true);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof HubSessionChanged) onSessionChanged();
        else setStorageError("Couldn’t load saved conversations.");
      } finally { if (!controller.signal.aborted) setPaging(false); }
    }
    void load();
    const refresh = () => { setAfter(null); setReload((value) => value + 1); };
    window.addEventListener("focus", refresh);
    return () => { controller.abort(); window.removeEventListener("focus", refresh); };
  }, [after, url, organizationId, userId, reload, onSessionChanged]);

  useEffect(() => {
    if (!conversationId || !lastId || transcriptReady) return;
    const controller = new AbortController();
    async function loadTranscript(id: string, version: string) {
      try {
        const response = await hubFetch(`${url}/${id}`, userId, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: { turns: HubTurn[] } = await response.json();
        if (!controller.signal.aborted) setTranscript({ id, lastId: version, turns: data.turns });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof HubSessionChanged) onSessionChanged();
        else setStorageError("Couldn’t load this conversation.");
      }
    }
    void loadTranscript(conversationId, lastId);
    return () => controller.abort();
  }, [conversationId, lastId, transcriptReady, url, userId, onSessionChanged, reload]);

  useEffect(() => {
    if (!transcriptReady || !transcript || transcript.id !== conversationId) return;
    const turnIds = transcript.turns.filter((turn) => turn.unread).map((turn) => turn.id);
    if (!turnIds.length) return;
    let saving = false;
    async function markRead() {
      if (saving || document.hidden) return;
      saving = true;
      const acknowledged = new Set<string>();
      try {
        for (let index = 0; index < turnIds.length; index += 500) {
          const batch = turnIds.slice(index, index + 500);
          const response = await hubFetch(`${url}/${conversationId}/read`, userId, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnIds: batch }),
          });
          if (!response.ok) break;
          for (const id of batch) acknowledged.add(id);
        }
      } catch (error) {
        if (error instanceof HubSessionChanged) onSessionChanged();
      } finally {
        if (acknowledged.size) {
          setTranscript((current) => current?.id === conversationId ? {
            ...current, turns: current.turns.map((turn) => acknowledged.has(turn.id) ? { ...turn, unread: false } : turn),
          } : current);
          refreshUnread();
        }
        saving = false;
      }
    }
    void markRead();
    document.addEventListener("visibilitychange", markRead);
    window.addEventListener("focus", markRead);
    window.addEventListener("online", markRead);
    return () => {
      document.removeEventListener("visibilitychange", markRead);
      window.removeEventListener("focus", markRead);
      window.removeEventListener("online", markRead);
    };
  }, [transcriptReady, conversationId, transcript, url, userId, onSessionChanged, refreshUnread]);

  const visible = agents.filter((item) => (item.name + " " + item.role).toLowerCase().includes(query.toLowerCase().trim()));
  const assigned = rooms.filter((room) => room.agentIds.includes(agent?.id));

  useEffect(() => {
    const active = requests.current;
    return () => { for (const request of active.values()) request.abort(); };
  }, []);
  useLayoutEffect(() => {
    followReply.current = true;
  }, [agent?.id, conversationId]);
  useLayoutEffect(() => {
    if (followReply.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [agent?.id, conversationId, messages.length, thread.pending, thread.partialReply]);

  function update(id: string, change: Partial<Thread>) {
    setThreads((previous) => ({ ...previous, [id]: { ...(previous[id] ?? empty), ...change } }));
  }
  async function send(text: string) {
    const content = text.trim();
    if (!agent || !content || !historyReady || !transcriptReady || thread.pending) return;
    const id = conversationId ?? crypto.randomUUID();
    if (requests.current.has(id)) return;
    setChoices((previous) => ({ ...previous, [agent.id]: id }));
    const controller = new AbortController();
    requests.current.set(id, controller);
    const turnId = thread.retry?.prompt === content ? thread.retry.id : crypto.randomUUID();
    update(id, { draft: "", pending: content, partialReply: "", error: null, completed: false });
    let retryable = true;
    try {
      const response = await hubFetch(`/api/organizations/${encodeURIComponent(organizationId)}/agents/${encodeURIComponent(agent.id)}/chat`, userId, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ stream: true, messages: [{ role: "user", content }], history: { id: turnId, conversationId: id } }), signal: controller.signal,
      });
      retryable = response.ok || response.status >= 500 || [408, 409, 429].includes(response.status);
      const turn = await readHubReply(response, turnId, (partialReply) => {
        if (!controller.signal.aborted) update(id, { partialReply });
      });
      if (controller.signal.aborted) return;
      setTranscript((current) => {
        if (current && current.id !== id && current !== transcript) return current;
        const updated = (current?.id === id ? current.turns : turns).filter((item) => item.id !== turn.id);
        return { id, lastId: turn.id, turns: [...updated, turn] };
      });
      setSummaries((previous) => [{ id, agentId: agent.id, title: summary?.title ?? content.slice(0, 160),
        preview: turn.reply.slice(0, 160), updatedAt: turn.createdAt, lastId: turn.id }, ...previous.filter((item) => item.id !== id)]);
      update(id, { pending: "", partialReply: "", retry: undefined, completed: true });
      refreshUnread();
    } catch (error) {
      if (error instanceof HubSessionChanged) { onSessionChanged(); return; }
      if (!controller.signal.aborted) {
        const detail = error instanceof Error ? error.message : "";
        update(id, { retry: { prompt: content, id: turnId }, draft: text, pending: "", partialReply: "",
          error: { detail: detail === genericReplyError ? "" : detail, retryable } });
      }
    } finally { requests.current.delete(id); }
  }

  function choice(item: Agent, compact: boolean) {
    return <button key={item.id} className={compact ? "hub-row" : "hub-tile"} aria-pressed={item.id === agent?.id} onClick={() => setSelected(item.id)}>
      <AgentPortrait agent={item} /><span><strong>{item.name}</strong>{compact && <small>{item.role}</small>}</span>
    </button>;
  }

  return <section className="agent-hub" aria-label="Agent hub">
    <aside className="hub-rail">
      <header><h1>Agent hub</h1><Button variant="ghost" size="icon-sm" aria-label={searching ? "Close agent search" : "Search agents"} onClick={() => { setSearching(!searching); setQuery(""); }}>{searching ? <X /> : <Search />}</Button>
        <Button variant="outline" size="icon-sm" aria-label="Create agent" title="Create agent" onClick={onCreate}><Plus /></Button></header>
      {searching && <input autoFocus type="search" aria-label="Search agents" placeholder="Search agents…" value={query} onChange={(event) => setQuery(event.target.value)} />}
      <div className="hub-roster"><div className="hub-tiles">{visible.slice(0, 3).map((item) => choice(item, false))}</div>
        {visible.slice(3).map((item) => choice(item, true))}
        {!visible.length && <p>{agents.length ? "No matching agents." : "No agents yet."}</p>}
      </div>
      <section className="hub-recent" aria-label="Conversation history">
        <div className="hub-recent-heading">
          <Button variant="ghost" size="sm" disabled={!agent || !historyReady} onClick={() => {
            const id = crypto.randomUUID();
            setChoices((previous) => ({ ...previous, [agent.id]: id }));
          }}><Plus />New chat</Button>
        </div>
        <div className="hub-recent-list">
          {summaries.map((item) => {
            const owner = agents.find((owner) => owner.id === item.agentId);
            if (!owner) return null;
            return <Button key={item.id} variant="ghost" className="hub-recent-item" title={item.title} aria-label={`${owner.name} · ${item.title}`} aria-current={conversationId === item.id ? "true" : undefined}
              onClick={() => { setSelected(owner.id); setChoices((previous) => ({ ...previous, [owner.id]: item.id })); }}>
              <AgentPortrait agent={owner} /><span><strong>{owner.name}</strong><small>{item.preview}</small></span>
            </Button>;
          })}
          {!summaries.some((item) => agents.some((owner) => owner.id === item.agentId)) && (historyReady ? <div className="hub-empty-history" role="img" aria-label="No conversation history"><Ghost size={30} strokeWidth={1.4} aria-hidden="true" /></div> : !storageError && <p>Loading conversations…</p>)}
        </div>
        {next && <Button variant="ghost" size="sm" disabled={paging} onClick={() => { setPaging(true); setAfter(next); }}>Load more conversations</Button>}
        {storageError && <div role="alert">{storageError} <Button variant="ghost" size="sm" onClick={() => setReload((value) => value + 1)}>Retry</Button></div>}
      </section>
    </aside>
    {agent ? <div className="hub-chat">
      <header className="hub-header">
        <button type="button" className="hub-identity" aria-label={`Customize ${agent.name}`} aria-haspopup="dialog" onClick={() => onEdit(agent.id)}>
          <AgentPortrait agent={agent} state={avatarState} small /><strong>{agent.name}</strong>
        </button>
        <span className="sr-only" role="status">{statusLabel}</span>
        <DropdownMenu><DropdownMenuTrigger render={<Button className="hub-menu-trigger" variant="outline" size="icon-sm" aria-label="Agent settings and rooms" />}><Settings2 /></DropdownMenuTrigger>
          <DropdownMenuContent align="end"><DropdownMenuItem onClick={() => onEdit(agent.id)}><Settings2 />Customize agent</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Assigned rooms</DropdownMenuLabel>
              {assigned.map((room) => <DropdownMenuItem key={room.id} onClick={() => onOpenRoom(room)}><Hash />{room.name}</DropdownMenuItem>)}
              <DropdownMenuItem onClick={() => onCreateRoom(agent.id)}><Plus />Start a room</DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent></DropdownMenu>
      </header>
      <div className="hub-history" ref={scroll} aria-label={`Conversation with ${agent.name}`} tabIndex={0}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          followReply.current = scrollHeight - scrollTop - clientHeight <= followReplyDistance;
        }}>
        {!transcriptReady && !storageError && <p role="status">Loading conversation…</p>}
        {transcriptReady && !messages.length && <div className="hub-welcome"><AgentPortrait agent={agent} animated /><h2>{agent.name}</h2><p>{agent.role}</p>
          <button disabled={!historyReady} onClick={() => void send("What can you help me with?")}><MessageCircle size={15} />What can you help me with?<ArrowUpRight size={14} /></button></div>}
        {messages.map((message, index) => <ChatMessage key={index} align={message.role === "user" ? "end" : "start"}>
          <Bubble variant={message.role === "user" ? "default" : "muted"}><BubbleContent className="hub-message-content">
            {message.role === "assistant" ? <AgentReply text={message.content} citations={message.citations} /> : <span className="whitespace-pre-wrap">{message.content}</span>}
          </BubbleContent></Bubble></ChatMessage>)}
      </div>
      <div className="hub-compose-wrap">
        {thread.error && <div className="hub-reply-error">
          <div className="hub-reply-error-copy" role="alert">
            <CircleAlert size={18} aria-hidden="true" />
            <div><strong>No reply received</strong><p>{thread.error.detail || "Your message is still in the composer."}</p></div>
          </div>
          <div className="hub-reply-error-actions">
            <Button type="button" variant="ghost" size="sm" disabled={composerDisabled} onClick={() => composer.current?.focus()}>Edit message</Button>
            {canRetry && <Button type="button" variant="outline" size="sm" disabled={composerDisabled} onClick={() => void send(thread.draft)}><RotateCcw />Retry response</Button>}
          </div>
        </div>}
        <form className="hub-composer" onSubmit={(event) => { event.preventDefault(); void send(thread.draft); }}>
          <textarea ref={composer} rows={1} maxLength={32000} disabled={composerDisabled} aria-label={`Message ${agent.name}`} placeholder={`Message ${agent.name}…`} value={thread.draft}
            onChange={(event) => update(conversationId ?? agent.id, { draft: event.target.value })} onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
            }} />
          <Button type="submit" size="icon-sm" disabled={composerDisabled || !thread.draft.trim()} aria-label="Send message"><ArrowUp /></Button>
        </form>
      </div>
    </div> : <div className="hub-welcome"><Bot size={42} /><h2>Create your first agent</h2><Button onClick={onCreate}><Plus />Create agent</Button></div>}
  </section>;
}
