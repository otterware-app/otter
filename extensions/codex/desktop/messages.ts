import { z } from "zod";
import { type Notification } from "./codex-app-server.ts";
import { TOOL_OUTPUT_CHARS, codexStep } from "@otter/core/extension-kit";
import type { ActiveTurn, Session } from "./session.ts";

const text = z.string().optional().catch(undefined);
const failure = z.object({ message: text }).nullish().catch(null);
const parts = z
  .array(z.object({ type: text, text }))
  .nullish()
  .catch(null);
export const itemSchema = z.object({
  type: text,
  id: text,
  text,
  content: parts,
  contentItems: parts,
  aggregatedOutput: z.string().nullish().catch(null),
  error: failure,
  result: z.object({ content: parts }).nullish().catch(null),
  command: text,
  commandActions: z
    .array(z.object({ type: text, command: text, path: text, query: text }))
    .optional()
    .catch(undefined),
  server: text,
  tool: text,
  arguments: z.unknown().optional(),
  path: text,
  query: text,
  changes: z
    .array(z.object({ path: text }))
    .optional()
    .catch(undefined),
});
type Item = z.infer<typeof itemSchema>;
const endedTurn = z.object({ id: text, status: text, error: failure });
const notification = z.object({
  turn: endedTurn.optional().catch(undefined),
  item: itemSchema.optional().catch(undefined),
  threadId: text,
  delta: text,
  error: failure,
  willRetry: z.boolean().catch(false),
});
type Params = z.infer<typeof notification>;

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

const joinedText = (parts: { text?: string }[] | null | undefined) =>
  (parts ?? []).map((part) => part?.text ?? "").join("\n");

export function userText(item: Item): string {
  const content = item.content;
  return (content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

export function handleNotification(session: Session, { method, params: raw }: Notification): void {
  const params = notification.parse(raw);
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

type EndedTurn = z.infer<typeof endedTurn>;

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
