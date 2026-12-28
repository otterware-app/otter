import type { ChatStep, ChatTurn, ChatTurnItem } from "@otter/contracts/chats";
import { isReceived, isWritten, type ReceivedItem } from "./chat-runs.ts";
import { runReplyIds } from "./chat-state.ts";
import { basename, linkedFiles } from "./chat-tabs.ts";

type StepItem = Extract<ChatTurnItem, { kind: "step" }>;

export type OpenReply = {
  turns: ChatTurn[];
  at: number;
  reply: ChatTurn & { items: ChatTurnItem[] };
};

export function openReply(turns: ChatTurn[]): OpenReply | null {
  const at = turns.findLastIndex((turn) => !turn.spoken);
  const last = turns[at];
  if (last?.role !== "assistant") return null;
  const reply = { ...last, items: [...(last.items ?? [])] };
  return { turns: replaceAt(turns, at, reply), at, reply };
}

function replaceAt<T>(list: T[], at: number, value: T): T[] {
  return list.map((item, i) => (i === at ? value : item));
}

export function withReply({ turns, at, reply }: OpenReply, changes: Partial<ChatTurn>): ChatTurn[] {
  return replaceAt(turns, at, { ...reply, ...changes });
}

function continuedTextIndex(items: ChatTurnItem[], id: string | undefined): number {
  if (id) return items.findIndex((item) => isWritten(item) && item.id === id);
  const last = items.at(-1);
  return last && isWritten(last) ? items.length - 1 : -1;
}

export function writeText(
  items: ChatTurnItem[],
  { id, text, replaces }: { id?: string; text: string; replaces: boolean },
): ChatTurnItem[] {
  const index = continuedTextIndex(items, id);
  const previous = items[index];
  if (previous?.kind !== "text") return [...items, { kind: "text", id, text }];
  return replaceAt(items, index, { ...previous, text: replaces ? text : previous.text + text });
}

/** Puts what someone else sent the agent where it came, once however often it's said. */
export const withReceived = (items: ChatTurnItem[], item: ReceivedItem): ChatTurnItem[] =>
  items.some((known) => isReceived(known) && known.id === item.id) ? items : [...items, item];

const isUnfinished = (item: ChatTurnItem): item is StepItem =>
  item.kind === "step" && item.output === undefined;

const isRunningTool = (item: ChatTurnItem) => isUnfinished(item) && !item.step.compaction;

type StepPlace = { turnIndex: number; itemIndex: number };

function placeInEarlierReply(
  { turns, at }: OpenReply,
  belongs: (item: ChatTurnItem) => boolean,
): StepPlace | null {
  const turnIndex = turns.findLastIndex(
    (turn, i) =>
      i !== at && turn.role === "assistant" && !turn.finishedAt && turn.items?.some(belongs),
  );
  if (turnIndex < 0) return null;
  return { turnIndex, itemIndex: turns[turnIndex].items!.findIndex(belongs) };
}

function placeOfResult(open: OpenReply, id: string | undefined): StepPlace | null {
  const { items } = open.reply;
  const inThisReply = (itemIndex: number) =>
    itemIndex < 0 ? null : { turnIndex: open.at, itemIndex };
  const hasId = (item: ChatTurnItem) => item.kind === "step" && item.id === id;
  const mayBeIts = (item: ChatTurnItem) => id === undefined || item.id === undefined || hasId(item);
  const running = items.findLastIndex((item) => isRunningTool(item) && mayBeIts(item));
  if (id) {
    const named = inThisReply(items.findLastIndex(hasId));
    return named ?? placeInEarlierReply(open, hasId) ?? inThisReply(running);
  }
  return inThisReply(running) ?? placeInEarlierReply(open, isRunningTool);
}

export function withStepResult(open: OpenReply, id: string | undefined, output: string) {
  const place = placeOfResult(open, id);
  if (!place) return open.turns;
  const turn = open.turns[place.turnIndex];
  const items = turn.items?.map((item, i) =>
    item.kind === "step" && i === place.itemIndex ? { ...item, output } : item,
  );
  return replaceAt(open.turns, place.turnIndex, { ...turn, items });
}

const finished = (turn: ChatTurn, finishedAt: number): ChatTurn => ({
  ...turn,
  finishedAt,
  items: turn.items?.map((item) => (isUnfinished(item) ? { ...item, output: "" } : item)),
});

export function withRunFinished({ turns, at }: OpenReply, error?: string): ChatTurn[] {
  const now = Date.now();
  const run = runReplyIds(turns);
  return turns.map((turn, i) => {
    if (i === at) return { ...finished(turn, now), ...(error !== undefined && { error }) };
    return run.has(turn.id) && !turn.finishedAt ? finished(turn, now) : turn;
  });
}

const editedFiles = (step: ChatStep) =>
  step.kind === "edit"
    ? (step.detail ?? "")
        .split("\n")
        .filter(Boolean)
        .map((path) => ({ title: basename(path), href: path }))
    : [];

export const filesMentioned = (items: ChatTurnItem[]) =>
  items.flatMap((item) => {
    if (item.kind === "step") return editedFiles(item.step);
    return isReceived(item) ? [] : linkedFiles(item.text);
  });
