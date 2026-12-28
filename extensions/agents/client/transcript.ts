import type {
  ChatContextMeta,
  ChatDelivery,
  ChatSender,
  ChatTurn,
  ChatTurnItem,
} from "@otter/contracts/chats";
import { openClawAgentId } from "./agent-providers.ts";
import type { AgentId } from "./api.ts";
import { agentNameOf } from "./chat-list.ts";
import {
  continuesSteer,
  isCompaction,
  isReceived,
  shownItems,
  splitAnswer,
  staysInView,
  type ReceivedItem,
  type ReplyLayout,
} from "./chat-runs.ts";
import { useChats } from "./chat-state.ts";
import { isQuiet } from "./chat-shelves.ts";
import type { StepItem } from "./work-log.ts";

/** How many compactions a reply opens with: those ran before the agent read your message. */
export function openingCompactions(items: ChatTurnItem[]): number {
  const at = items.findIndex((item) => !isCompaction(item));
  return at < 0 ? items.length : at;
}

export type MessageRow = {
  kind: "message";
  turn: ChatTurn;
  /** The compaction that ran before the agent read it, done: its divider stays above it. */
  compaction: StepItem | null;
  /** The agent compacts before it reads it: it waits, dashed, under "Compacting for". */
  waiting: boolean;
  /** When the run it waits on started, for "Compacting for". */
  runStartedAt?: number;
  /** It steered the run in flight (sent or promoted from the queue), marked where a steer starts. */
  steered: "steer" | "promoted" | null;
};

export type ReplyRow = {
  kind: "reply";
  turn: ChatTurn;
  layout: ReplyLayout | undefined;
  live: boolean;
  /** What started its run when that wasn't your message, over all of it. */
  request: ReceivedItem | null;
  /** "Working for" at its top, unless the run compacts first (shown above its message). */
  working: boolean;
  /** What it did, as shown: under a closed fold, only the compactions that stay between. */
  work: ChatTurnItem[];
  /** Its answer, out of the folds, once the run is done. */
  answer: string;
  /** The agent was lost mid-reply: the rest shows once it's back. */
  detached: boolean;
  /** Sending its message again could fix its error. */
  retry: boolean;
  /** The mail, events and files it changed, once it's done. */
  showsChanges: boolean;
};

export type TranscriptRow = MessageRow | ReplyRow;

type TranscriptState = {
  streaming: boolean;
  detached: boolean;
  retryable: boolean;
  expanded: ReadonlySet<string>;
};

export function transcriptRows(
  turns: ChatTurn[],
  layouts: Map<string, ReplyLayout>,
  state: TranscriptState,
): TranscriptRow[] {
  const runStartedAt = turns.find((turn) => layouts.get(turn.id)?.working)?.startedAt;
  const latestWrittenId = turns.findLast((t) => !t.spoken)?.id;
  return turns.map((turn, index): TranscriptRow => {
    if (turn.role === "user")
      return {
        kind: "message",
        turn,
        ...compactionBefore(turns[index + 1], layouts),
        runStartedAt,
        steered: startedSteer(turns, index),
      };
    const answersMessage = turns[index - 1]?.role === "user";
    const reply = replyRow(turn, layouts.get(turn.id), answersMessage, state.expanded);
    const canRecover = turn.id === latestWrittenId && !state.streaming;
    return {
      ...reply,
      detached: canRecover && state.detached,
      retry: canRecover && state.retryable,
    };
  });
}

function compactionBefore(
  reply: ChatTurn | undefined,
  layouts: Map<string, ReplyLayout>,
): Pick<MessageRow, "compaction" | "waiting"> {
  const items = reply?.role === "assistant" ? shownItems(reply) : [];
  const last = items[openingCompactions(items) - 1];
  if (last?.kind !== "step") return { compaction: null, waiting: false };
  const live = Boolean(reply && layouts.get(reply.id)?.live);
  const waiting = live && last.output === undefined;
  return { compaction: waiting ? null : last, waiting };
}

function startedSteer(turns: ChatTurn[], index: number): MessageRow["steered"] {
  const { intent } = turns[index];
  if (intent !== "steer" && intent !== "promoted") return null;
  return continuesSteer(turns, index) ? null : intent;
}

const isRunning = (item: ChatTurnItem) => item.kind === "step" && item.output === undefined;

function replyRow(
  turn: ChatTurn,
  layout: ReplyLayout | undefined,
  answersMessage: boolean,
  expanded: ReadonlySet<string>,
): Omit<ReplyRow, "detached" | "retry"> {
  const live = Boolean(layout?.live);
  const all = shownItems(turn);
  const shownAboveMessage = answersMessage ? openingCompactions(all) : 0;
  const compactingFirst = live && all.slice(0, shownAboveMessage).some(isRunning);
  const first = all[shownAboveMessage];
  const request = isReceived(first) ? first : null;
  const items = all.slice(shownAboveMessage + (request ? 1 : 0));
  const { work, answer } =
    !live && layout?.answers ? splitAnswer(items) : { work: items, answer: "" };
  const folded = Boolean(layout?.foldedUnder && !expanded.has(layout.foldedUnder));
  return {
    kind: "reply",
    turn,
    layout,
    live,
    request,
    working: Boolean(layout?.working) && !compactingFirst,
    work: folded ? leftInView(work) : work,
    answer,
    showsChanges: !live && Boolean(turn.changes?.length),
  };
}

/** Compactions in a row are one. */
const leftInView = (items: ChatTurnItem[]) =>
  items.filter(
    (item, i) => staysInView(item) && !(isCompaction(item) && isCompaction(items[i + 1])),
  );

/**
 * A chat's turns as its transcript shows them: what the voice said for one answer in a call, in
 * parts (that it's checking, then the answer), is one turn, at the last part.
 */
export function callTurns(turns: ChatTurn[]): ChatTurn[] {
  const merged = new Map<string, string | null>();
  let parts: ChatTurn[] = [];
  const flush = () => {
    if (parts.length > 1) {
      for (const part of parts.slice(0, -1)) merged.set(part.id, null);
      merged.set(parts[parts.length - 1].id, parts.map(spokenText).filter(Boolean).join(" "));
    }
    parts = [];
  };
  for (const turn of turns) {
    if (turn.role === "user") flush();
    else if (turn.spoken) parts.push(turn);
  }
  flush();
  if (merged.size === 0) return turns;
  return turns.flatMap((turn) => {
    const said = merged.get(turn.id);
    if (said === undefined) return [turn];
    return said === null ? [] : [{ ...turn, items: [{ kind: "text" as const, text: said }] }];
  });
}

const spokenText = (turn: ChatTurn) =>
  (turn.items ?? [])
    .map((item) => (item.kind === "text" ? item.text : ""))
    .join("")
    .trim();

export const isScheduled = (
  delivered: ChatDelivery,
): delivered is Extract<ChatDelivery, { kind: "automation" }> =>
  delivered.kind === "automation" && Boolean(delivered.jobId || delivered.name);

/** Who sent the agent something, by name: the scheduled task, or the agent whose chat it came from. */
export function senderName(
  sender: ChatSender,
  provider: AgentId,
  agents: Parameters<typeof agentNameOf>[0],
): string {
  if (sender.scheduled) return ["Scheduled", sender.name].filter(Boolean).join(" · ");
  const agent = openClawAgentId(sender.sessionId ?? null);
  return agent ? `From ${agentNameOf(agents, provider, agent)}` : "From another agent";
}

/** The chat something was sent from, when it's one of yours here: a chat you don't have isn't named. */
export const useSourceChat = (provider: AgentId, sessionId: string | undefined) =>
  useChats((s) =>
    sessionId
      ? s.conversations.find((c) => c.provider === provider && c.sessionId === sessionId)
      : undefined,
  );

/**
 * The line over a turn no message of yours started: a scheduled task's result, or a message the agent
 * sent. A result that names no task came with no word of the scheduler, so it claims none.
 */
export function deliveryLabel(turn: ChatTurn): string | null {
  const delivered = turn.delivered;
  if (!delivered) return null;
  const at = turn.startedAt
    ? new Date(turn.startedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : null;
  if (isScheduled(delivered)) return ["Scheduled", delivered.name, at].filter(Boolean).join(" · ");
  if (isQuiet(turn)) return ["Notice", at].filter(Boolean).join(" · ");
  const from = delivered.kind === "message" ? delivered.from : undefined;
  return [from ? `From ${from}` : "Sent to you", at].filter(Boolean).join(" · ");
}

/** What a message's mail context is called on its chip. */
export const contextLabel = (context: ChatContextMeta) =>
  context.count > 1 ? `${context.count} conversations` : (context.subjects[0] ?? "1 conversation");
