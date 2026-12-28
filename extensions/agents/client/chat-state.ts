import type { ChatDevice as Device } from "@otter/contracts/agent-operations";
import { create } from "zustand";
import {
  type Chat,
  type ChatContextMeta,
  type ChatTab,
  type ChatTurn,
} from "@otter/contracts/chats";
import {
  type ApprovalRequest,
  type ChatAttachment,
  type ChatQuestion,
  type AgentId,
  type BackgroundWork,
  type ProviderSnapshot,
  type Skill,
} from "./api.ts";
import type { SentAttachment } from "./chat-attachments.ts";
import type { Citation } from "./chat-cite.ts";

export type { ChatTab, ChatTurn };

export type Conversation = Chat & {
  /**
   * The turn in flight (its request id), kept on this device so one the app
   * quits during is picked up again on the next launch, where the provider's
   * runs outlive it.
   */
  openRequest?: string | null;
  loaded: boolean;
  /** As core listed it: its turns say once they're loaded. */
  lastMessageAt?: number;
};

export type Run = {
  requestId: string;
  convoId: string;
  provider: AgentId;
  /** Handed off (OpenClaw's yield): the subagents it waits on, each by its label when it has one. */
  waiting?: (string | null)[];
};

export type Outgoing = {
  id: string;
  convoId: string;
  provider: AgentId;
  question: string;
  input: string;
  skill?: Skill;
  title: string;
  context?: ChatContextMeta;
  attachments?: ChatAttachment[];
  sent?: SentAttachment[];
  citations?: Citation[];
};

export type QueuedMessage = Outgoing;

/** Object identity lasts one sign-in. Only the local copy id survives a session expiry. */
export type ChatOwner = { id: string; userId: string; legacy: boolean };

export type ChatsState = {
  owner: ChatOwner | null;
  conversations: Conversation[];
  ready: boolean;
  device: Device | null;
  activeId: string;
  activeTabs: Record<string, string>;
  watched: string | null;
  runs: Record<string, Run>;
  /** What each agent says its sessions left running. Only ever what it last said: never kept. */
  background: Record<AgentId, readonly BackgroundWork[]>;
  unseen: ReadonlySet<string>;
  approvals: { requestId: string; approval: ApprovalRequest }[];
  questions: { requestId: string; question: ChatQuestion }[];
  queue: QueuedMessage[];
  /** The queued message being edited in its chat's composer, and the draft it took the place of. */
  editingQueued: { id: string; convoId: string; savedDraft: string } | null;
  hydrating: string | null;
  drafts: Record<string, string>;
  citations: Record<string, Citation[]>;
  /** The message a chat search opened the chat on, until the next search. */
  found: { turnId: string; query: string } | null;
  /** Failed answers (by turn id) that sending their message again could fix. */
  retries: Record<string, Outgoing>;
  /** Derived chat IDs superseded by the synced original chat for the same session. */
  replacedIds: Record<string, string>;
};

export function clampTitle(text: string): string {
  const t = text.trim();
  if (!t) return "New chat";
  return t.length > 56 ? `${t.slice(0, 56)}…` : t;
}

/** The agents as last listed: what a chat's errors and first turn need to know of its agent. */
export let knownAgents: ProviderSnapshot[] = [];
export function updateProviders(providers: ProviderSnapshot[]) {
  knownAgents = providers;
}

export const knownAgent = (id: AgentId) => knownAgents.find((p) => p.id === id);

/** Its agent is set when it starts: until then it shows the one new chats start with. */
export function newConversation(provider: AgentId = ""): Conversation {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: "New chat",
    provider,
    sessionId: null,
    sessionOwned: false,
    lastResponseId: null,
    device: null,
    createdAt: now,
    updatedAt: now,
    returnedAt: now,
    tabs: [],
    turns: [],
    loaded: true,
  };
}

const isSteer = (t: ChatTurn) =>
  t.role === "user" && (t.intent === "steer" || t.intent === "promoted");

/**
 * The replies of the latest run: the last one, and those before it that a steer continued. What's
 * said in a call is no run's, and comes after the reply of a run going meanwhile.
 */
export function runReplyIds(turns: ChatTurn[]): Set<string> {
  const ids = new Set<string>();
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (turns[i].spoken) {
      if (turns[i].role === "user" && ids.size > 0) break;
      continue;
    }
    if (turns[i].role === "assistant") ids.add(turns[i].id);
    else if (!isSteer(turns[i])) break;
  }
  return ids;
}

/** The run in flight is compacting its context: it can't take a steer until that's done. */
export function isCompacting(turns: ChatTurn[]): boolean {
  const run = runReplyIds(turns);
  return turns.some(
    (t) =>
      run.has(t.id) &&
      !t.finishedAt &&
      t.items?.some((i) => i.kind === "step" && i.step.compaction && i.output === undefined),
  );
}

export const compactingIn = (convoId: string) =>
  isCompacting(get().conversations.find((c) => c.id === convoId)?.turns ?? []);

export const isBlank = (c: Conversation) => c.loaded && c.turns.length === 0;

export const hasDraft = (drafts: Record<string, string>, id: string) => Boolean(drafts[id]?.trim());

export type NewDraft = Pick<Conversation, "id" | "provider" | "createdAt">;

/** Only a chat that runs on the device that started it (Claude's, Codex's) has a device. */
export const isElsewhere = (c: Conversation, device: Device | null) =>
  c.device !== null && c.device.id !== device?.id;

export const emptyChats = (): ChatsState => ({
  owner: null,
  conversations: [],
  ready: false,
  device: null,
  activeId: "",
  activeTabs: {},
  watched: null,
  runs: {},
  background: {},
  unseen: new Set(),
  approvals: [],
  questions: [],
  queue: [],
  editingQueued: null,
  hydrating: null,
  drafts: {},
  citations: {},
  found: null,
  retries: {},
  replacedIds: {},
});

export const useChats = create<ChatsState>(emptyChats);

export const { getState: get, setState: set } = useChats;

export function ownsEvent(event: { owner?: string }): boolean {
  const { owner } = get();
  return !!owner && (owner.legacy ? event.owner === undefined : event.owner === owner.id);
}

export function captureChatOwner() {
  const { owner } = get();
  return () => get().owner === owner;
}

/** A gateway can reject an old request after its account's screens have already gone. */
export function rethrowIfCurrent(current: () => boolean) {
  return (error: unknown) => {
    if (current()) throw error;
    return undefined;
  };
}

export function useCurrentChatOwner() {
  const owner = useChats((s) => s.owner);
  return () => !!owner && get().owner === owner;
}

export function patchConversation(id: string, fn: (c: Conversation) => Conversation): void {
  set((s) => ({ conversations: s.conversations.map((c) => (c.id === id ? fn(c) : c)) }));
}

/** Keeps a chat where it sits in the list through a change that isn't news. */
export const inPlace = (c: Conversation) => ({ returnedAt: c.returnedAt ?? c.updatedAt });

export function setDraft(convoId: string, text: string): void {
  set((s) => ({ drafts: { ...s.drafts, [convoId]: text } }));
}

/** The id of the chat for an agent's session that had none: every device gives it the same. */
export const deliveredChatId = (provider: AgentId, sessionId: string) =>
  `${provider}-${sessionId}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64);
