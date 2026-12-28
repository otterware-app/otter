import { host } from "@otter/client/host";
import { openClawAgentId } from "./agent-providers.ts";
import { agentApi, type AgentNoticeKind, type AgentId } from "./api.ts";
import { isWritten } from "./chat-runs.ts";
import { get, knownAgent, type Run, ownsEvent, captureChatOwner } from "./chat-state.ts";

/** When each turn started in this window, and which runs were initiated from this device. */
export const runStartedAt = new Map<string, number>();

export const localRuns = new Set<string>();

const FINISHED_NOTIFY_MIN_MS = 15_000;

/** Active in-app notices from agents, so opening the chat or resolving an ask clears them. */
const notices = new Map<string, { close: () => void; chat?: string }>();

export function resetNotices() {
  runStartedAt.clear();
  localRuns.clear();
  deliveries.clear();
  for (const notice of notices.values()) notice.close();
  notices.clear();
}

export function showAgentInAppNotice(
  notice: {
    owner?: string;
    id: string;
    kind: AgentNoticeKind;
    title: string;
    body?: string;
    chat?: string;
  },
  openChat: (chatId: string) => void,
): void {
  if (!ownsEvent(notice) || !host().focused()) return;
  const current = captureChatOwner();
  if (notice.chat && get().watched === notice.chat) return;
  notices.get(notice.id)?.close();
  const urgent = notice.kind === "approval" || notice.kind === "question";
  const close = host().notice({
    tone: urgent ? "warning" : "info",
    title: notice.title,
    body: notice.body || undefined,
    timeout: urgent ? 12_000 : 6_000,
    ...(notice.chat
      ? {
          action: {
            label: "Open",
            run: () => {
              if (current()) openChat(notice.chat!);
            },
          },
        }
      : {}),
    onGone: () => {
      if (notices.get(notice.id)?.close === close) notices.delete(notice.id);
    },
  });
  notices.set(notice.id, { close, chat: notice.chat });
}

export function dismissAgentNotices(match: { id?: string; chat?: string }): void {
  if (!match.id && !match.chat) return;
  for (const [id, entry] of notices) {
    if ((match.id && id === match.id) || (match.chat && entry.chat === match.chat)) {
      notices.delete(id);
      entry.close();
    }
  }
  void agentApi.dismissNotification(match).catch(() => {});
}

export function forgetAsk(run: Run, askId: string): void {
  dismissAgentNotices({ id: `${run.provider}:${run.requestId}:${askId}` });
  const session = get().conversations.find((c) => c.id === run.convoId)?.sessionId;
  if (session) void agentApi.noteResolved(session, askId).catch(() => {});
}

/** What an agent delivered recently enough to notify about once it's read (by request id). */
export const deliveries = new Map<string, { title: string; taskName?: string }>();

export const DELIVERY_NOTIFIES_MS = 10 * 60 * 1000;

/** A run of the agent's own that ended without writing anything (it had nothing to say) leaves no turn. */
export function isSilentAgentTurn(convoId: string, requestId: string): boolean {
  const turns = get().conversations.find((c) => c.id === convoId)?.turns ?? [];
  const turn = turns.find((t) => t.id === `a-${requestId}`);
  return Boolean(
    turn &&
    !turns.some((t) => t.id === `u-${requestId}`) &&
    !turn.text &&
    !turn.error &&
    !(turn.items ?? []).some((item) =>
      item.kind === "step" ? true : isWritten(item) && item.text.trim(),
    ),
  );
}

function windowAttention(convoId: string): { viewing: boolean; appFocused: boolean } {
  const focused = host().focused();
  const viewing = focused && get().watched === convoId;
  return { viewing, appFocused: focused && !viewing };
}

/** Who an agent's notification is from: an OpenClaw gateway's agent, and its kind's mark. */
function senderOf(provider: AgentId, sessionId: string | null | undefined) {
  const persona = openClawAgentId(sessionId ?? null);
  const kind = knownAgent(provider)?.kind;
  const mark = kind ? host().agentMark(kind) : undefined;
  return { ...(persona ? { persona } : {}), ...(mark ? { mark } : {}) };
}

/** Every window reports what an agent asks; core notifies once, or shows an in-app notice if focused elsewhere. */
export function notifyAsk(
  run: Run,
  kind: "approval" | "question",
  id: string,
  title: string,
  body?: string,
  options?: string[],
): void {
  const key = `${run.provider}:${run.requestId}:${id}`;
  const convo = get().conversations.find((c) => c.id === run.convoId);
  const { viewing, appFocused } = windowAttention(run.convoId);
  void agentApi
    .notifyAsk({
      provider: run.provider,
      key,
      kind,
      title,
      body,
      chat: run.convoId,
      ...(convo?.sessionId ? { session: convo.sessionId } : {}),
      chatTitle: convo?.title,
      options,
      ...senderOf(run.provider, convo?.sessionId),
      viewing,
      appFocused,
    })
    .catch(() => {});
}

/**
 * An answer to the user's message (when started on this device and long enough to matter),
 * or what an agent delivered proactively: notifies when not viewing that chat.
 */
export function notifyFinished(run: Run): void {
  const delivered = deliveries.get(run.requestId);
  deliveries.delete(run.requestId);
  const convo = get().conversations.find((c) => c.id === run.convoId);
  if (!convo) return;
  if (!delivered) {
    if (!localRuns.has(run.requestId)) return;
    const started = runStartedAt.get(run.requestId);
    if (started !== undefined && Date.now() - started < FINISHED_NOTIFY_MIN_MS) return;
  }
  const text = convo.turns
    .find((t) => t.id === `a-${run.requestId}`)
    ?.items?.findLast(isWritten)
    ?.text.trim();
  if (!text) return;
  const key = `${run.provider}:${run.requestId}`;
  const { viewing, appFocused } = windowAttention(run.convoId);
  void agentApi
    .notifyAsk({
      provider: run.provider,
      key,
      kind: delivered ? "message" : "finished",
      title: delivered?.title ?? convo.title,
      chat: run.convoId,
      ...(convo.sessionId ? { session: convo.sessionId } : {}),
      chatTitle: delivered?.title ?? convo.title,
      taskName: delivered?.taskName,
      body: text.length > 200 ? `${text.slice(0, 200)}…` : text,
      ...senderOf(run.provider, convo.sessionId),
      viewing,
      appFocused,
    })
    .catch(() => {});
}
