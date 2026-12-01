import type { HubCitation } from "../../../shared/room-chat";

export type HubTurn = {
  id: string;
  conversationId: string;
  agentId: string;
  createdAt: number;
  prompt: string;
  reply: string;
  unread?: boolean;
  citations?: HubCitation[];
};

export function hubHistoryPath(organizationId: string) {
  return `/api/organizations/${encodeURIComponent(organizationId)}/agent-hub-history`;
}

export function hubUnreadKey(organizationId: string, userId: string) {
  return [`${hubHistoryPath(organizationId)}/unread`, userId] as const;
}

export function historyPrefix(userId: string, organizationId: string) {
  return `nautilus:agent-chat:v1:${encodeURIComponent(userId)}:${encodeURIComponent(organizationId)}:`;
}

export function readHistory(prefix: string): HubTurn[] {
  const turns: HubTurn[] = [];
  const storage = window.localStorage;
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    let turn;
    try { turn = JSON.parse(storage.getItem(key) ?? "null"); }
    catch { continue; }
    if (turn && typeof turn.id === "string" && key === prefix + turn.id &&
      typeof turn.conversationId === "string" && typeof turn.agentId === "string" &&
      typeof turn.createdAt === "number" && typeof turn.prompt === "string" && typeof turn.reply === "string") turns.push(turn);
  }
  return turns;
}

export type HubSummary = { id: string; agentId: string; title: string; preview: string; lastId: string; updatedAt: number };
export type HubPage = { summaries: HubSummary[]; next: string | null };
export class HubSessionChanged extends Error {}

export async function hubFetch(url: string, userId: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("X-Hub-User", userId);
  const response = await fetch(url, { ...init, headers, credentials: "include", cache: "no-store" });
  if ([401, 403, 404].includes(response.status)) throw new HubSessionChanged();
  return response;
}

export async function fetchHubUnread([url, userId]: ReturnType<typeof hubUnreadKey>): Promise<{ count: number }> {
  const response = await hubFetch(url, userId);
  if (!response.ok) throw new Error("Couldn’t load unread agent messages.");
  return response.json();
}

export async function readHubReply(response: Response, turnId: string, onPartialReply: (text: string) => void): Promise<HubTurn> {
  const failure = "The agent could not complete this response. Please try again.";
  if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/x-ndjson")) {
    const result = await response.json().catch(() => null);
    if (response.ok && result?.turn?.id === turnId) return result.turn;
    throw new Error(typeof result?.error === "string" ? result.error : failure);
  }
  if (!response.body) throw new Error(failure);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let partialReply = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(failure);
      const lines = (buffer + value).split("\n");
      buffer = lines.pop()!;
      const previousReply = partialReply;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (typeof event.error === "string") throw new Error(event.error);
        if (event.turn?.id === turnId) return event.turn;
        if (event.reset === true) partialReply = "";
        if (typeof event.delta === "string") partialReply += event.delta;
      }
      if (partialReply !== previousReply) onPartialReply(partialReply);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function importHubHistory(url: string, userId: string, organizationId: string, signal: AbortSignal) {
  const prefix = historyPrefix(userId, organizationId);
  let legacy: HubTurn[] = [];
  try { legacy = readHistory(prefix); } catch { /* Browser storage may be disabled. */ }
  let importError = "";
  for (const turn of legacy) {
    const response = await hubFetch(url, userId, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...turn, userId }), signal,
    });
    if (!response.ok) {
      importError = "Some browser chats couldn’t be imported. Their local copies are still available.";
      continue;
    }
    window.localStorage.removeItem(prefix + turn.id);
  }
  return importError;
}
