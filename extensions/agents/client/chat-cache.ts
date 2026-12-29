import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import * as Effect from "effect/Effect";
import {
  stored,
  coreTurns,
  scheduleSave,
  flushSaves,
  flushSave,
  writing,
  hasPendingSave,
  resetSaves,
} from "./chat-saves.ts";
import { recoverSaves } from "./chat-recovery.ts";
import {
  readChatStorage,
  readChatMap,
  writeChatStorage,
  selectChatStorage,
} from "./chat-device.ts";
import { ipc, listen } from "@otter/client/bridge";
import { host } from "@otter/client/host";
import {
  type Conversation,
  type NewDraft,
  hasDraft,
  newConversation,
  type ChatsState,
  type ChatOwner,
  emptyChats,
  rethrowIfCurrent,
  ownsEvent,
  set,
  get,
  isBlank,
  useChats,
} from "./chat-state.ts";
import { deliveredChatId } from "@otter/contracts/chats";
import { tellWatching, stopWatching } from "./chat-presence.ts";

const readActive = S.decodeUnknownSync(S.String);
const readDrafts = S.decodeUnknownSync(
  readableItems(S.Struct({ id: S.String, provider: S.String, createdAt: S.Finite })),
);
function restoreNewDrafts(owner: string, drafts: Record<string, string>): Conversation[] {
  return readChatStorage(owner, "new-drafts", readDrafts, [])
    .filter((d) => hasDraft(drafts, d.id))
    .map(({ id, provider, createdAt }) => ({
      ...newConversation(provider),
      id,
      createdAt,
      updatedAt: createdAt,
    }));
}

export async function searchChatMessages(query: string) {
  const { owner } = get();
  if (!owner) return [];
  const current = () => get().owner === owner;
  const matches = await ipc("chats:search", { query, owner: owner.id }).catch(
    rethrowIfCurrent(current),
  );
  return current() && matches ? matches : [];
}

export const showFoundMessage = (found: ChatsState["found"]) => set({ found });

/** The turns in flight when the app last quit, read before anything writes the key again. */
let savedOpenRequests: Record<string, string> = {};

/** Chats core has listed: one gone from its list was deleted, one never in it is new here. */
const coreIds = new Set<string>();

const fromCore = new WeakSet<Conversation>();

const asLoaded = (c: Conversation) => {
  fromCore.add(c);
  if (c.loaded) {
    for (const turn of c.turns) stored.set(turn, c.id);
    coreTurns.set(c.id, new Set(c.turns.map((t) => t.id)));
  }
  return c;
};

/** Called before the phone restarts for an update. A failed save must prevent the restart. */
export async function flushChats(): Promise<void> {
  for (;;) {
    const { owner } = get();
    flushDrafts();
    await recoverSaves(owner);
    if (owner) await Effect.runPromise(flushSaves(owner));
    if (get().owner === owner) return flushDrafts();
  }
}

function keepOnDevice(state: ChatsState, prev: ChatsState): void {
  const { owner } = state;
  if (!owner || owner !== prev.owner) return;
  if (state.activeId !== prev.activeId) writeChatStorage(owner.id, "active", state.activeId);
  if (state.activeTabs !== prev.activeTabs)
    writeChatStorage(owner.id, "active-tabs", state.activeTabs);
  if (state.drafts !== prev.drafts || state.conversations !== prev.conversations) saveDrafts();
  if (state.conversations === prev.conversations) return;
  const before = new Map(prev.conversations.map((c) => [c.id, c]));
  const open: Record<string, string> = {};
  for (const c of state.conversations) {
    if (c.openRequest) open[c.id] = c.openRequest;
    if (c === before.get(c.id) || fromCore.has(c) || !c.loaded || c.turns.length === 0) continue;
    scheduleSave(c.id);
  }
  writeChatStorage(owner.id, "open-requests", open);
}

let draftTimer: ReturnType<typeof setTimeout> | null = null;

function saveDrafts(): void {
  draftTimer ??= setTimeout(writeDrafts, 300);
}

function writeDrafts(): void {
  draftTimer = null;
  const { owner, conversations, drafts } = get();
  if (!owner) return;
  const ids = new Set(conversations.map((c) => c.id));
  const kept = Object.fromEntries(
    Object.entries(drafts).filter(([id, text]) => text.trim() && ids.has(id)),
  );
  const fresh: NewDraft[] = conversations
    .filter((c) => isBlank(c) && kept[c.id])
    .map(({ id, provider, createdAt }) => ({ id, provider, createdAt }));
  writeChatStorage(owner.id, "drafts", kept);
  writeChatStorage(owner.id, "new-drafts", fresh);
}

// A refresh or quit inside the debounce would lose the last keystrokes.
function flushDrafts(): void {
  if (draftTimer) {
    clearTimeout(draftTimer);
    writeDrafts();
  }
}

let listing = 0;
async function loadChats(): Promise<void> {
  const { owner } = get();
  if (!owner) return;
  const ticket = ++listing;
  // A failed replay remains pending for the next refresh or flush. The other chats still load.
  await recoverSaves(owner)?.catch(() => {});
  if (ticket !== listing) return;
  const { chats, device } = await ipc("chats:list", { owner: owner.id });
  if (ticket !== listing) return;
  const known = new Set(coreIds);
  for (const chat of chats) coreIds.add(chat.id);
  set((s) => {
    const mine = new Map(s.conversations.map((c) => [c.id, c]));
    const listed = new Set(chats.map((c) => c.id));
    const conversations: Conversation[] = chats.map((chat) => {
      const local = mine.get(chat.id);
      if (
        local &&
        (local.updatedAt >= chat.updatedAt || s.runs[chat.id] || hasPendingSave(chat.id))
      )
        return local;
      return asLoaded({
        ...chat,
        turns: local?.turns ?? [],
        loaded: false,
        openRequest: chat.sessionId
          ? (local?.openRequest ?? savedOpenRequests[chat.id] ?? null)
          : null,
      });
    });
    for (const c of s.conversations) {
      if (!listed.has(c.id) && (!known.has(c.id) || s.runs[c.id] || hasPendingSave(c.id)))
        conversations.push(c);
    }
    // A derived chat (made by a tap's catch-up) gives way to the original chat for its session
    // once that syncs, unless removing it now would lose what it holds.
    const originals = new Map<string, string>();
    for (const c of conversations) {
      if (c.sessionId && c.id !== deliveredChatId(c.provider, c.sessionId)) {
        originals.set(`${c.provider}:${c.sessionId}`, c.id);
      }
    }
    heldDerived.clear();
    for (const c of conversations) {
      if (!c.sessionId || c.id !== deliveredChatId(c.provider, c.sessionId)) continue;
      const original = originals.get(`${c.provider}:${c.sessionId}`);
      if (!original) continue;
      if (derivedBusy(s, c)) heldDerived.add(c.id);
      else adoptSoon.set(c.id, original);
    }
    const unseen = new Set([...s.unseen].filter((id) => conversations.some((c) => c.id === id)));
    conversations.sort((a, b) => b.updatedAt - a.updatedAt);
    let activeId = s.activeId;
    if (!conversations.some((c) => c.id === activeId)) {
      const blank =
        conversations.find((c) => isBlank(c) && !hasDraft(s.drafts, c.id)) ?? newConversation();
      if (!conversations.includes(blank)) conversations.unshift(blank);
      activeId = blank.id;
    }
    return { conversations, device, ready: true, activeId, unseen };
  });
  for (const [id, original] of adoptSoon) void adoptDerived(id, original);
  adoptSoon.clear();
}

const adoptSoon = new Map<string, string>();

/** Derived chats kept beside their original while they're busy: looked at again once they aren't. */
const heldDerived = new Set<string>();

const adopting = new Set<string>();

/** What removing a derived chat would lose now: its run, a draft, a queued message. */
function derivedBusy(s: ChatsState, c: Conversation): boolean {
  return Boolean(
    s.runs[c.id] ||
    c.openRequest ||
    hasDraft(s.drafts, c.id) ||
    s.queue.some((m) => m.convoId === c.id) ||
    s.editingQueued?.convoId === c.id,
  );
}

/**
 * Moves a derived chat into its original, in core: saved there before the derived chat is
 * deleted, and neither changed here until it is. One that fails stays, to try again.
 */
async function adoptDerived(id: string, originalId: string): Promise<void> {
  const { owner } = get();
  if (!owner || adopting.has(id)) return;
  adopting.add(id);
  try {
    await Effect.runPromise(flushSave(id, owner));
    if (get().owner !== owner) return;
    const derived = get().conversations.find((c) => c.id === id);
    if (!derived || hasPendingSave(id) || derivedBusy(get(), derived)) return;
    const into = await ipc("chats:adopt", { from: id, into: originalId, owner: owner.id });
    if (!into || get().owner !== owner) return;
    coreIds.delete(id);
    coreTurns.delete(id);
    set((s) => {
      const draft = s.drafts[id];
      return {
        conversations: s.conversations.flatMap((c) => {
          if (c.id === id) return s.runs[id] ? [c] : [];
          if (c.id !== originalId || !c.loaded) return [c];
          const have = new Set(c.turns.map((t) => t.id));
          const added = into.turns.filter((t) => !have.has(t.id));
          const adopted = new Map(into.turns.map((t) => [t.id, t]));
          // A turn this window hasn't changed since core had it takes what the move made of it.
          const turns = c.turns.map((t) =>
            stored.get(t) === originalId ? (adopted.get(t.id) ?? t) : t,
          );
          const updated = turns.some((t, i) => t !== c.turns[i]);
          if (added.length === 0 && !updated && c.updatedAt >= into.updatedAt) return [c];
          for (const turn of [...turns.filter((t, i) => t !== c.turns[i]), ...added])
            stored.set(turn, originalId);
          const known = coreTurns.get(originalId);
          for (const turn of into.turns) known?.add(turn.id);
          // Core has these already: not a change of this window's to save.
          const next = {
            ...c,
            turns: [...turns, ...added],
            updatedAt: Math.max(c.updatedAt, into.updatedAt),
          };
          fromCore.add(next);
          return [next];
        }),
        activeId: s.activeId === id ? originalId : s.activeId,
        watched: s.watched === id ? originalId : s.watched,
        replacedIds: { ...s.replacedIds, [id]: originalId },
        unseen: new Set([...s.unseen].filter((u) => u !== id)),
        ...(draft && !hasDraft(s.drafts, originalId)
          ? { drafts: { ...s.drafts, [originalId]: draft } }
          : {}),
      };
    });
  } catch {
    if (get().owner === owner) heldDerived.add(id);
  } finally {
    if (get().owner === owner) adopting.delete(id);
  }
}

/** Loads under way: whoever asks while one is going waits for it, so nothing is added to a chat it then replaces. */
const loading = new Map<string, Promise<void>>();

const MAX_HYDRATED_CHATS = 8;

const hydratedOrder: string[] = [];

const retainedChats = new Map<string, number>();

/** Mounted previews reload on eviction, so keep their turns until the previews unmount. */
export function retainChat(id: string): () => void {
  const { owner } = get();
  retainedChats.set(id, (retainedChats.get(id) ?? 0) + 1);
  return () => {
    if (get().owner !== owner) return;
    const remaining = retainedChats.get(id)! - 1;
    if (remaining === 0) retainedChats.delete(id);
    else retainedChats.set(id, remaining);
  };
}

function touchHydrated(id: string): void {
  const idx = hydratedOrder.indexOf(id);
  if (idx >= 0) hydratedOrder.splice(idx, 1);
  hydratedOrder.push(id);
}

export function loadChat(id: string): Promise<void> {
  const { owner } = get();
  if (!owner) return Promise.resolve();
  touchHydrated(id);
  let load = loading.get(id);
  if (!load) {
    load = readChat(id, owner).finally(() => {
      if (loading.get(id) === load) loading.delete(id);
    });
    loading.set(id, load);
  }
  return load;
}

async function readChat(id: string, owner: ChatOwner): Promise<void> {
  const chat = await ipc("chats:get", { id, owner: owner.id }).catch(
    rethrowIfCurrent(() => get().owner === owner),
  );
  if (!chat || get().owner !== owner) return;
  touchHydrated(id);
  set((s) => {
    const evict = new Set<string>();
    while (hydratedOrder.length > MAX_HYDRATED_CHATS) {
      const oldest = hydratedOrder.findIndex(
        (candidate) =>
          candidate !== id &&
          candidate !== s.activeId &&
          !s.runs[candidate] &&
          !retainedChats.has(candidate) &&
          !hasPendingSave(candidate),
      );
      if (oldest === -1) break;
      evict.add(hydratedOrder.splice(oldest, 1)[0]!);
    }
    return {
      conversations: s.conversations.map((c) => {
        if (c.id === id && !c.loaded) {
          return asLoaded({ ...chat, loaded: true, openRequest: c.openRequest });
        }
        if (evict.has(c.id) && c.loaded) {
          return asLoaded({ ...c, turns: [], loaded: false });
        }
        return c;
      }),
    };
  });
}

export function selectChatOwner(owner: ChatOwner | null, copy: string | undefined) {
  listing++;
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = null;
  if (get().owner?.id === copy) flushDrafts();
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = null;
  const interrupt = resetSaves(copy);
  selectChatStorage(copy);
  coreIds.clear();
  heldDerived.clear();
  adopting.clear();
  adoptSoon.clear();
  loading.clear();
  hydratedOrder.length = 0;
  retainedChats.clear();
  savedOpenRequests = {};
  if (!owner) {
    set(emptyChats());
    interrupt();
    return;
  }
  const drafts = readChatMap(owner.id, "drafts");
  savedOpenRequests = readChatMap(owner.id, "open-requests");
  set({
    ...emptyChats(),
    owner,
    conversations: restoreNewDrafts(owner.id, drafts),
    activeId: readChatStorage(owner.id, "active", readActive, ""),
    activeTabs: readChatMap(owner.id, "active-tabs"),
    drafts,
  });
  interrupt();
  void recoverSaves(owner)?.catch(() => {});
}

export function startCache() {
  useChats.subscribe(keepOnDevice);
  host().onLeave(flushDrafts);
  useChats.subscribe(tellWatching);
  host().onFocusChange(tellWatching);
  host().onLeave(stopWatching);
}

let reloadTimer: ReturnType<typeof setTimeout> | null = null;

function reloadSoon(): void {
  reloadTimer ??= setTimeout(() => {
    reloadTimer = null;
    void loadChats().catch(() => {});
  }, 200);
}

export function followCache() {
  void loadChats().catch(() => {});
  const offs = [
    listen("chats:changed", (event) => {
      if (!ownsEvent(event)) return;
      const { ids } = event;
      if (ids.length > 0 && ids.every((id) => writing(id))) return;
      // Written elsewhere (the relay, another tab): what this window keeps of them goes whole next time.
      for (const c of get().conversations)
        if (ids.includes(c.id) && !writing(c.id)) for (const turn of c.turns) stored.delete(turn);
      reloadSoon();
    }),
    // A derived chat held beside its original gives way once its run, draft or queue is done.
    useChats.subscribe((s, prev) => {
      if (s.owner !== prev.owner && s.owner) void loadChats().catch(() => {});
      if (reloadTimer || heldDerived.size === 0) return;
      for (const c of s.conversations)
        if (heldDerived.has(c.id) && !derivedBusy(s, c)) return reloadSoon();
    }),
  ];
  return () => {
    for (const off of offs) off();
    listing++;
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = null;
  };
}
