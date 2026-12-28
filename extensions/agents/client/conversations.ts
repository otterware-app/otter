import { host } from "@otter/client/host";
import { type Chat, type ChatTurn } from "@otter/contracts/chats";
import { canRunChat, isProviderUsable, openClawAgentId } from "./agent-providers.ts";
import { agentApi, type ChatSession, type AgentId, type ProviderSnapshot } from "./api.ts";
import type { Citation } from "./chat-cite.ts";
import { count } from "@otter/client/usage";
import {
  set,
  get,
  patchConversation,
  isBlank,
  newConversation,
  clampTitle,
  hasDraft,
  type Conversation,
  type ChatsState,
  isElsewhere,
  knownAgents,
  captureChatOwner,
  rethrowIfCurrent,
} from "./chat-state.ts";
import { dismissAgentNotices } from "./run-notices.ts";
import * as Effect from "effect/Effect";
import { deleteAfterSaving } from "./chat-saves.ts";
import { loadChat } from "./chat-cache.ts";
import { forgetConversation } from "./chat-turns.ts";
import { turnsFromMessages } from "./session-transcript.ts";

export function setCitations(convoId: string, update: (list: Citation[]) => Citation[]): void {
  set((s) => ({ citations: { ...s.citations, [convoId]: update(s.citations[convoId] ?? []) } }));
}

export function showChat(id: string): void {
  dismissAgentNotices({ chat: id });
  set((s) => {
    if (!s.unseen.has(id)) return s.activeId === id ? s : { activeId: id };
    const unseen = new Set(s.unseen);
    unseen.delete(id);
    return { activeId: id, unseen };
  });
}

export function watchChat(id: string | null): void {
  if (id) dismissAgentNotices({ chat: id });
  if (id && get().watched !== id) count("agent_chats_opened");
  set((s) => {
    if (!id || !s.unseen.has(id)) return s.watched === id ? s : { watched: id };
    const unseen = new Set(s.unseen);
    unseen.delete(id);
    return { watched: id, unseen };
  });
}

/** Marks chats read, as opening them would: their notices go too. */
export function markChatsSeen(ids: Iterable<string>): void {
  const seen = new Set(ids);
  for (const id of seen) dismissAgentNotices({ chat: id });
  set((s) => ({ unseen: new Set([...s.unseen].filter((id) => !seen.has(id))) }));
}

/** Marks a chat unread, to come back to: on this device. */
export function markChatUnseen(id: string): void {
  set((s) => (s.unseen.has(id) ? s : { unseen: new Set(s.unseen).add(id) }));
}

/** Snoozing or settling a pinned chat unpins it; bringing one back puts it at the top. */
export async function shelveChat(
  id: string,
  change: Pick<Chat, "snoozedUntil" | "settledAt">,
): Promise<void> {
  const current = captureChatOwner();
  if (!get().conversations.find((c) => c.id === id)?.loaded) await loadChat(id);
  if (!current()) return;
  const now = Date.now();
  // Waking or unsettling it, one that settled on its own included.
  const back = change.snoozedUntil == null && change.settledAt == null;
  patchConversation(id, (c) => ({
    ...c,
    ...change,
    ...(back ? { returnedAt: now } : { pinnedAt: null }),
    updatedAt: now,
  }));
}

/** `at`: where it goes among the pinned chats, which keep to their `pinnedAt` (now: last). */
export async function pinChat(id: string, pinned: boolean, at?: number): Promise<void> {
  const current = captureChatOwner();
  if (!get().conversations.find((c) => c.id === id)?.loaded) await loadChat(id);
  if (!current()) return;
  const now = Date.now();
  patchConversation(id, (c) => ({
    ...c,
    pinnedAt: pinned ? (at ?? now) : null,
    ...(pinned ? { snoozedUntil: null, settledAt: null } : { returnedAt: now }),
    updatedAt: now,
  }));
}

export function discardDraft(id: string): void {
  const convo = get().conversations.find((c) => c.id === id);
  set((s) => {
    const drafts = { ...s.drafts };
    delete drafts[id];
    if (!convo || !isBlank(convo)) return { drafts };
    const conversations = s.conversations.filter((c) => c.id !== id);
    if (s.activeId !== id) return { drafts, conversations };
    const next = newConversation(convo.provider);
    return { drafts, conversations: [next, ...conversations], activeId: next.id };
  });
}

/** `onAgent`: the agent keeps chats' names too (its snapshot's `titles`). */
export async function renameChat(id: string, title: string, onAgent: boolean): Promise<void> {
  const current = captureChatOwner();
  const name = title.trim();
  if (!get().conversations.find((c) => c.id === id)?.loaded) await loadChat(id);
  if (!current()) return;
  const convo = get().conversations.find((c) => c.id === id);
  if (!convo || !name || name === convo.title) return;
  patchConversation(id, (c) => ({ ...c, title: name, updatedAt: Date.now() }));
  if (onAgent && convo.sessionId)
    void agentApi
      .retitle(convo.provider, convo.sessionId, { title: name })
      .catch((error: unknown) => {
        if (current())
          host().notice({
            tone: "error",
            title: "Renamed in Otter, but couldn’t update the agent’s session",
            body: error instanceof Error ? error.message : String(error),
          });
      });
}

/** A call started in a chat without a session: the session it started is the chat's. */
export function setChatSession(id: string, provider: AgentId, sessionId: string): void {
  patchConversation(id, (c) => (c.sessionId ? c : { ...c, provider, sessionId }));
}

/** The turn being said in a call, by chat and who's saying it. */
const saying = new Map<string, string>();
export const resetSpoken = () => saying.clear();

/** What's said in a call, as it's heard: a turn for each thing said, done once it's final. */
export function hearSpoken(id: string, role: ChatTurn["role"], text: string, final: boolean): void {
  const key = `${id}:${role}`;
  const turnId = saying.get(key) ?? `v-${crypto.randomUUID()}`;
  if (final) saying.delete(key);
  else saying.set(key, turnId);
  const now = Date.now();
  let first = false;
  patchConversation(id, (c) => {
    const was = c.turns.find((t) => t.id === turnId);
    const said = final
      ? text.trim()
      : `${(was?.role === "user" ? was.text : spokenText(was)) ?? ""}${text}`.trimStart();
    const turn: ChatTurn = {
      id: turnId,
      role,
      ...(role === "user" ? { text: said } : { text: "", items: [{ kind: "text", text: said }] }),
      spoken: true,
      startedAt: was?.startedAt ?? now,
      ...(final && { finishedAt: now }),
    };
    first = final && role === "user" && !c.turns.some((t) => t.role === "user" && t.id !== turnId);
    return {
      ...c,
      title: first ? clampTitle(text) : c.title,
      updatedAt: now,
      returnedAt: now,
      snoozedUntil: null,
      settledAt: null,
      turns: was ? c.turns.map((t) => (t.id === turnId ? turn : t)) : [...c.turns, turn],
    };
  });
  if (first) void regenerateTitle(id).catch(() => {});
}

/** The call ended: what was being said when it did is all of it. */
export function endSpoken(id: string): void {
  for (const role of ["user", "assistant"]) {
    const turnId = saying.get(`${id}:${role}`);
    if (!turnId) continue;
    saying.delete(`${id}:${role}`);
    const now = Date.now();
    patchConversation(id, (c) => ({
      ...c,
      turns: c.turns.map((t) => (t.id === turnId ? { ...t, finishedAt: t.finishedAt ?? now } : t)),
    }));
  }
}

const spokenText = (turn: ChatTurn | undefined) =>
  turn?.items?.map((item) => (item.kind === "text" ? item.text : "")).join("");

/** Asks the chat's agent to title it again from its first message. */
export async function regenerateTitle(id: string): Promise<void> {
  const current = captureChatOwner();
  if (!get().conversations.find((c) => c.id === id)?.loaded) await loadChat(id);
  if (!current()) return;
  const convo = get().conversations.find((c) => c.id === id);
  const message = convo?.turns.find((t) => t.role === "user")?.text.trim();
  if (!convo?.sessionId || !message) return;
  const title = await agentApi
    .retitle(convo.provider, convo.sessionId, { message })
    .catch(rethrowIfCurrent(current));
  if (title && current())
    patchConversation(id, (c) => ({ ...c, title: clampTitle(title), updatedAt: Date.now() }));
}

export function newChat(provider: AgentId): string {
  const { conversations, drafts } = get();
  const blank = conversations.find((c) => isBlank(c) && !hasDraft(drafts, c.id));
  if (blank) {
    if (blank.provider !== provider) patchConversation(blank.id, (c) => ({ ...c, provider }));
    showChat(blank.id);
    return blank.id;
  }
  const fresh = newConversation(provider);
  set((s) => ({ conversations: [fresh, ...s.conversations], activeId: fresh.id }));
  return fresh.id;
}

export function deleteConversation(id: string, provider: AgentId): void {
  const { owner } = get();
  const running = get().runs[id];
  const target = get().conversations.find((c) => c.id === id);
  if (!target || !owner) return;
  forgetConversation(id);
  if (target.sessionId && target.sessionOwned) {
    void agentApi.deleteSession(target.provider, target.sessionId).catch(() => {});
  }
  if (!isBlank(target))
    Effect.runFork(
      deleteAfterSaving(id, owner).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            if (get().owner === owner)
              host().notice({ tone: "error", title: "Couldn't delete the chat" });
          }),
        ),
      ),
    );
  set((s) => {
    const conversations = s.conversations.filter((c) => c.id !== id);
    const request = running?.requestId;
    const unseen = new Set(s.unseen);
    unseen.delete(id);
    const { [id]: _run, ...runs } = s.runs;
    const { [id]: _draft, ...drafts } = s.drafts;
    const { [id]: _citations, ...citations } = s.citations;
    const { [id]: _tab, ...activeTabs } = s.activeTabs;
    const left = {
      runs,
      drafts,
      citations,
      activeTabs,
      queue: s.queue.filter((message) => message.convoId !== id),
      editingQueued: s.editingQueued?.convoId === id ? null : s.editingQueued,
      retries: Object.fromEntries(
        Object.entries(s.retries).filter(([, message]) => message.convoId !== id),
      ),
      watched: s.watched === id ? null : s.watched,
      approvals: s.approvals.filter((a) => a.requestId !== request),
      questions: s.questions.filter((q) => q.requestId !== request),
      unseen,
    };
    if (s.activeId !== id) return { conversations, ...left };
    const next = conversations[0] ?? newConversation(provider);
    return {
      conversations: conversations.includes(next) ? conversations : [next, ...conversations],
      activeId: next.id,
      ...left,
    };
  });
}

/** A new chat with the conversation up to this reply. */
export async function forkChat(convoId: string, turnId: string): Promise<string | undefined> {
  const current = captureChatOwner();
  const convo = get().conversations.find((c) => c.id === convoId);
  const at = convo?.turns.findIndex((t) => t.id === turnId) ?? -1;
  if (!convo?.sessionId || at < 0) return;
  const later = convo.turns.slice(at + 1).filter((t) => t.role === "user");
  const sessionId = await agentApi
    .fork(
      convo.provider,
      convo.sessionId,
      later[0] && {
        requestId: later[0].id.startsWith("u-") ? later[0].id.slice("u-".length) : undefined,
        fromEnd: later.length - 1,
      },
    )
    .catch(rethrowIfCurrent(current));
  if (!current() || !sessionId) return;
  const fork: Conversation = {
    ...newConversation(convo.provider),
    title: convo.title,
    sessionId,
    sessionOwned: true,
    device: convo.device,
    turns: convo.turns.slice(0, at + 1).map((t, i) => (i === at ? { ...t, forked: true } : t)),
  };
  set((s) => ({ conversations: [fork, ...s.conversations], activeId: fork.id }));
  return fork.id;
}

/**
 * A chat whose agent was removed goes on with that OpenClaw gateway added again: its session
 * (`agent:<id>:…`) is the gateway's own, so no other kind, and no other gateway, has it.
 */
export function canReconnect(
  s: Pick<ChatsState, "runs" | "device">,
  chat: Conversation,
  providers: ProviderSnapshot[],
): boolean {
  return (
    !isElsewhere(chat, s.device) &&
    openClawAgentId(chat.sessionId) !== null &&
    !providers.some((p) => p.id === chat.provider) &&
    !s.runs[chat.id]
  );
}

/** The gateways a chat whose agent was removed can go on with: the OpenClaw ones that work here. */
export const reconnectTargets = (providers: ProviderSnapshot[]) =>
  providers.filter((p) => p.kind === "openclaw" && isProviderUsable(p));

/** Moves a chat whose agent was removed onto `provider`, once that gateway has its session. Throws why not. */
export async function reconnectChat(id: string, provider: ProviderSnapshot): Promise<void> {
  const current = captureChatOwner();
  await loadChat(id);
  if (!current()) return;
  const chat = get().conversations.find((c) => c.id === id);
  if (
    !chat?.sessionId ||
    !canReconnect(get(), chat, knownAgents) ||
    reconnectTargets([provider]).length === 0
  )
    throw new Error("Choose a connected OpenClaw gateway for this chat.");
  if (!canRunChat(provider, chat.sessionId))
    throw new Error("This chat's agent is turned off. Turn it on in Settings → Agents first.");
  const messages = await agentApi
    .sessionMessages(provider.id, chat.sessionId)
    .catch(rethrowIfCurrent(current));
  if (!current() || !messages) return;
  if (messages.length === 0)
    throw new Error(
      "This chat's session wasn't found on that gateway. Choose the gateway it ran on.",
    );
  const now = get().conversations.find((c) => c.id === id);
  if (now?.provider !== chat.provider || !canReconnect(get(), now, knownAgents))
    throw new Error("The chat or agent changed while reconnecting. Try again.");
  patchConversation(id, (c) => ({ ...c, provider: provider.id, updatedAt: Date.now() }));
}

/**
 * Opens one of an agent's sessions as a chat here: the one it already has, or a new one read from
 * the agent. Returns the chat.
 */
export function openServerSession(
  session: ChatSession,
  provider: AgentId,
  providerName: string,
): string | undefined {
  if (!get().owner) return undefined;
  const current = captureChatOwner();
  const existing = get().conversations.find(
    (c) => c.sessionId === session.id && c.provider === provider,
  );
  if (existing) {
    showChat(existing.id);
    return existing.id;
  }
  const convo: Conversation = {
    ...newConversation(provider),
    title: clampTitle(session.title || session.preview || `${providerName} session`),
    sessionId: session.id,
    updatedAt: session.lastActive,
  };
  set((s) => ({
    conversations: [
      convo,
      ...s.conversations.filter(
        (c) => !isBlank(c) || c.id === s.activeId || hasDraft(s.drafts, c.id),
      ),
    ],
    activeId: convo.id,
    hydrating: convo.id,
  }));
  agentApi
    .sessionMessages(provider, session.id)
    .then(
      (messages) => {
        if (!current()) return;
        const hydrated = turnsFromMessages(messages);
        patchConversation(convo.id, (c) => {
          // You wrote in it first; a run of the agent's own only comes after what was there.
          if (c.turns.some((t) => t.role === "user")) return c;
          const known = new Set(c.turns.map((t) => t.id));
          const before = hydrated.filter((t) => !known.has(t.id));
          return { ...c, turns: [...before, ...c.turns], updatedAt: Date.now() };
        });
      },
      () => {
        if (current()) host().notice({ tone: "error", title: "Couldn't open the session" });
      },
    )
    .finally(() => {
      if (current()) set((s) => (s.hydrating === convo.id ? { hydrating: null } : s));
    });
  return convo.id;
}
