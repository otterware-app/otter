import type { AgentPointer } from "@otter/contracts/relay";
import { agentApi, type AgentNoticeKind, type AgentNotificationsMode } from "./api.ts";
import { captureChatOwner, type ChatOwner } from "./chat-state.ts";
import { useChats, type Conversation } from "./chat-store.ts";

/** Whether an agent's notice of this kind shows, in this mode (core's notifyAsk decides alike). */
export const noticeShows = (mode: AgentNotificationsMode, kind: AgentNoticeKind) =>
  mode === "all" || (mode === "needs-you" && kind !== "finished");

export type PushPointer = Omit<AgentPointer, "channel" | "at">;

const KINDS = new Set<string>(["message", "finished", "approval", "question"]);

/** The pointer an agent's push carries (`AgentPushMetadata`), when it's one this app reads. */
export function pushPointer(metadata: unknown, userId: string | null): PushPointer | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const { kind, userId: user, pointer } = metadata as Record<string, unknown>;
  if (kind !== "agent" || (userId !== null && user !== userId)) return null;
  if (typeof pointer !== "object" || pointer === null) return null;
  const p = pointer as Record<string, unknown>;
  if (typeof p.agentId !== "string" || !p.agentId || !KINDS.has(p.kind as string)) return null;
  return {
    ...(p as PushPointer),
    sessionKey: typeof p.sessionKey === "string" ? p.sessionKey : null,
    resolved: p.resolved === true,
  };
}

/** The session a silent push says was read or answered on another device, so its alerts go. */
export function clearedSession(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const { kind, sessionKey } = metadata as Record<string, unknown>;
  return kind === "agent-clear" && typeof sessionKey === "string" ? sessionKey : null;
}

/** The chat a pointer is about, when there is one here yet. */
export const pointerChat = (conversations: Conversation[], pointer: PushPointer) =>
  pointer.sessionKey ? conversations.find((c) => c.sessionId === pointer.sessionKey) : undefined;

const PUSHED_CHAT_WAIT_MS = 15_000;

/**
 * What a tapped push opens: the chat it points at, or why there's none. `missing`: it points at no
 * session; `timeout`: no chat for it came in time; `failed`: the agent couldn't be asked to catch up.
 */
export type PushFailure =
  | { failure: "missing" | "timeout" }
  | { failure: "failed"; error: unknown };
export type PushedChat = { chat: Conversation } | PushFailure;

/**
 * The chat a tapped push opens: the one it points at, or, for a session with no chat here yet,
 * the one the agent makes of it once asked to catch up (or the account brings). Never another.
 */
export async function pushedChat(pointer: PushPointer): Promise<PushedChat> {
  const current = captureChatOwner();
  const { sessionKey } = pointer;
  if (!sessionKey) return { failure: "missing" };
  const find = () => pointerChat(useChats.getState().conversations, pointer);
  const here = find();
  if (here) return { chat: here };
  return new Promise<PushedChat>((resolve) => {
    const done = (result: PushedChat) => {
      clearTimeout(timer);
      off();
      resolve(result);
    };
    const off = useChats.subscribe(() => {
      if (!current()) return done({ failure: "missing" });
      const chat = find();
      if (chat) done({ chat });
    });
    const timer = setTimeout(() => done({ failure: "timeout" }), PUSHED_CHAT_WAIT_MS);
    Promise.resolve()
      .then(() => (current() ? agentApi.delivered(sessionKey, pointer.kind) : undefined))
      .catch((error: unknown) => {
        if (!current()) return;
        const chat = find();
        done(chat ? { chat } : { failure: "failed", error });
      });
  });
}

export type LocalSession = { agentId: string; sessionKey: string };

export function localNotificationChat(
  data: Record<string, unknown> | undefined,
  owner: ChatOwner,
): string | null {
  if (data?.userId !== owner.userId) return null;
  if (data.owner !== undefined && data.owner !== owner.id) return null;
  return typeof data.chat === "string" && data.chat ? data.chat : null;
}

/** The agent session a local notification carries, when it does. */
export function localSession(data: Record<string, unknown> | undefined): LocalSession | null {
  const { agentId, sessionKey } = data ?? {};
  return typeof agentId === "string" && agentId && typeof sessionKey === "string" && sessionKey
    ? { agentId, sessionKey }
    : null;
}

/**
 * The chat a local notification names, once the store has loaded: by its id, the chat that
 * replaced it, or (after a restart, when what replaced what is forgotten) its session; `missing`
 * if it was deleted.
 */
export async function localChat(id: string, session?: LocalSession | null): Promise<PushedChat> {
  const current = captureChatOwner();
  const check = (): PushedChat | null => {
    if (!current()) return { failure: "missing" };
    const state = useChats.getState();
    const target = state.replacedIds[id] ?? id;
    const chat =
      state.conversations.find((c) => c.id === target) ??
      (session
        ? state.conversations.find(
            (c) => c.provider === session.agentId && c.sessionId === session.sessionKey,
          )
        : undefined);
    if (chat) return { chat };
    return state.ready ? { failure: "missing" } : null;
  };
  const immediate = check();
  if (immediate) return immediate;
  return new Promise<PushedChat>((resolve) => {
    const done = (result: PushedChat) => {
      clearTimeout(timer);
      off();
      resolve(result);
    };
    const off = useChats.subscribe(() => {
      const result = check();
      if (result) done(result);
    });
    const timer = setTimeout(() => done({ failure: "timeout" }), PUSHED_CHAT_WAIT_MS);
  });
}

/**
 * What tells one tapped notification from another. iOS gives every push about a chat the same
 * identifier (APNs' collapse id, one per chat), so it's that with the notification's date and the
 * event the push points at.
 */
export function tapId(identifier: string, date: number, metadata?: unknown): string {
  const pointer =
    typeof metadata === "object" && metadata !== null
      ? (metadata as { pointer?: unknown }).pointer
      : undefined;
  const p =
    typeof pointer === "object" && pointer !== null ? (pointer as Record<string, unknown>) : {};
  const event = [p.kind, p.at, p.approvalId, p.questionId].filter(
    (part) => typeof part === "string" || typeof part === "number",
  );
  return [identifier, date, ...event].join("|");
}

/**
 * Follows taps on notifications, by `tapId`: each opens its chat once it's found, unless another
 * tap came meanwhile. One opened isn't opened again (an app a tap launched hears it twice); one
 * that failed says so, and can be tried or tapped again. `open` may wait (for sheets to close),
 * and says whether the chat opened; `cancelOpen` gives up that wait, when a newer tap comes or
 * taps stop being followed.
 */
export function followTaps({
  open,
  failed,
  cancelOpen,
}: {
  open: (chatId: string) => boolean | void | Promise<boolean>;
  failed: (failure: PushFailure, retry: () => void) => void;
  cancelOpen?: () => void;
}) {
  let pending: string | undefined;
  let opened: string | undefined;
  let opening: string | undefined;
  let stopped = false;
  const off = useChats.subscribe((state, previous) => {
    if (state.owner !== previous.owner) stop();
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    off();
    if (opening !== undefined) cancelOpen?.();
  }
  function tap(id: string, chat: () => Promise<{ chat: { id: string } } | PushFailure>): void {
    if (stopped || id === opened || id === pending) return;
    if (opening !== undefined) cancelOpen?.();
    pending = id;
    const retry = () => tap(id, chat);
    void chat()
      .catch((error: unknown): PushFailure => ({ failure: "failed", error }))
      .then(async (result) => {
        if (stopped || pending !== id) return;
        if (!("chat" in result)) {
          pending = undefined;
          return failed(result, retry);
        }
        opening = id;
        try {
          if ((await open(result.chat.id)) !== false && !stopped) opened = id;
        } catch (error) {
          cancelOpen?.();
          if (!stopped) failed({ failure: "failed", error }, retry);
        } finally {
          if (opening === id) opening = undefined;
          if (pending === id) pending = undefined;
        }
      });
  }
  return { tap, stop };
}

/** Whether a push shows while the app is open: by the setting, and not for the chat on screen. */
export function pushShows(
  pointer: PushPointer,
  mode: AgentNotificationsMode,
  watched: Conversation | undefined,
): boolean {
  if (!noticeShows(mode, pointer.kind)) return false;
  return !pointer.sessionKey || watched?.sessionId !== pointer.sessionKey;
}
