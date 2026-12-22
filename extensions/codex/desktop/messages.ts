import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { type Notification } from "./codex-app-server.ts";
import { TOOL_OUTPUT_CHARS, codexStep } from "@otter/core/extension-kit";
import type { ActiveTurn, Session } from "./session.ts";

const text = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const failure = S.optional(S.NullOr(S.Struct({ message: text }))).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(null))),
);
const parts = S.optional(S.NullOr(S.Array(S.Struct({ type: text, text })))).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(null))),
);
export const itemSchema = S.Struct({
  type: text,
  id: text,
  text,
  content: parts,
  contentItems: parts,
  aggregatedOutput: S.optional(S.NullOr(S.String)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
  ),
  error: failure,
  result: S.optional(S.NullOr(S.Struct({ content: parts }))).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
  ),
  command: text,
  commandActions: S.optional(
    S.Array(S.Struct({ type: text, command: text, path: text, query: text })),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  server: text,
  tool: text,
  arguments: S.optional(S.Unknown),
  path: text,
  query: text,
  changes: S.optional(S.Array(S.Struct({ path: text }))).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
type Item = typeof itemSchema.Type;
const endedTurn = S.Struct({ id: text, status: text, error: failure });
const notification = S.Struct({
  turn: S.optional(endedTurn).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  item: S.optional(itemSchema).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  threadId: text,
  delta: text,
  error: failure,
  willRetry: S.Boolean.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(false))),
    S.withDecodingDefault(Effect.succeed(false)),
  ),
});
const readNotification = S.decodeUnknownSync(notification);
type Params = typeof notification.Type;

export function toolOutput(item: Item): string {
  return fullOutput(item).slice(0, TOOL_OUTPUT_CHARS) || "(done)";
}

function fullOutput(item: Item): string {
  switch (item.type) {
    case "commandExecution":
      return String(item.aggregatedOutput ?? "");
    case "mcpToolCall": {
      return item.error?.message ?? joinedText(item.result?.content);
    }
    case "dynamicToolCall":
      return joinedText(item.contentItems);
    case "fileChange": {
      const changes = item.changes;
      return (changes ?? []).map((change) => change.path).join("\n");
    }
    default:
      return "";
  }
}

const joinedText = (parts: readonly { text?: string }[] | null | undefined) =>
  (parts ?? []).map((part) => part?.text ?? "").join("\n");

export function userText(item: Item): string {
  const content = item.content;
  return (content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

export function handleNotification(session: Session, { method, params: raw }: Notification): void {
  const params = readNotification(raw);
  const { turn } = session;
  if (!turn || isForAnotherThread(session, params)) return;
  switch (method) {
    case "turn/started":
      return rememberTurnId(turn, params);
    case "item/agentMessage/delta":
      return appendText(turn, String(params.delta ?? ""));
    case "item/started":
      return startItem(turn, params.item ?? {});
    case "item/completed":
      return completeItem(turn, params.item ?? {});
    case "error":
      return rememberError(turn, params);
    case "turn/completed":
      return endTurn(turn, params.turn ?? {});
  }
}

const isForAnotherThread = (session: Session, { threadId }: Params) =>
  Boolean(threadId) && threadId !== session.threadId;

function rememberTurnId(turn: ActiveTurn, params: Params) {
  turn.turnId ??= params.turn?.id ?? null;
}

function appendText({ text }: ActiveTurn, delta: string) {
  if (delta) text.append(delta);
}

function startItem({ requestId, emit, text }: ActiveTurn, item: Item) {
  if (item.type === "agentMessage") text.start(item.id);
  const step = codexStep(item);
  if (step) emit({ requestId, type: "tool", id: item.id, step });
}

function completeItem({ requestId, emit, text }: ActiveTurn, item: Item) {
  if (codexStep(item))
    emit({ requestId, type: "toolResult", id: item.id, output: toolOutput(item) });
  else if (item.type === "agentMessage" && typeof item.text === "string") text.snapshot(item.text);
}

function rememberError(turn: ActiveTurn, params: Params) {
  if (params.willRetry) return;
  turn.error = params.error?.message ?? "agent_error";
}

type EndedTurn = typeof endedTurn.Type;

function endTurn(turn: ActiveTurn, ended: EndedTurn) {
  const isAnotherTurn = turn.turnId && ended.id && ended.id !== turn.turnId;
  if (isAnotherTurn) return;
  if (ended.status === "interrupted") turn.cancelRequested = true;
  const { requestId, emit } = turn;
  if (ended.status === "completed") emit({ requestId, type: "done", responseId: null });
  else emit({ requestId, type: "error", message: endReason(turn, ended) });
  turn.finish();
}

function endReason(turn: ActiveTurn, { status, error }: EndedTurn): string {
  if (status === "interrupted") return "cancelled";
  const message = error?.message ?? turn.error;
  return message ? `agent_error: ${message}` : "agent_error";
}
