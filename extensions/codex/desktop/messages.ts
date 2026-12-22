import { type Notification } from "./codex-app-server.ts";
import { TOOL_OUTPUT_CHARS, codexStep } from "@otter/core/extension-kit";
import type { ActiveTurn, Session } from "./session.ts";

export type Item = { type?: string; id?: string } & Record<string, unknown>;

export function toolOutput(item: Item): string {
  return fullOutput(item).slice(0, TOOL_OUTPUT_CHARS) || "(done)";
}

function fullOutput(item: Item): string {
  switch (item.type) {
    case "commandExecution":
      return String(item.aggregatedOutput ?? "");
    case "mcpToolCall": {
      const error = item.error as { message?: string } | null;
      const result = item.result as { content?: { text?: string }[] } | null;
      return error?.message ?? joinedText(result?.content);
    }
    case "dynamicToolCall":
      return joinedText(item.contentItems as { text?: string }[] | null);
    case "fileChange": {
      const changes = item.changes as { path?: string }[] | undefined;
      return (changes ?? []).map((change) => change.path).join("\n");
    }
    default:
      return "";
  }
}

const joinedText = (parts: { text?: string }[] | null | undefined) =>
  (parts ?? []).map((part) => part?.text ?? "").join("\n");

export function userText(item: Item): string {
  const content = item.content as { type?: string; text?: string }[] | undefined;
  return (content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

export function handleNotification(session: Session, { method, params }: Notification): void {
  const { turn } = session;
  if (!turn || isForAnotherThread(session, params)) return;
  switch (method) {
    case "turn/started":
      return rememberTurnId(turn, params);
    case "item/agentMessage/delta":
      return appendText(turn, String(params.delta ?? ""));
    case "item/started":
      return startItem(turn, params.item as Item);
    case "item/completed":
      return completeItem(turn, params.item as Item);
    case "error":
      return rememberError(turn, params);
    case "turn/completed":
      return endTurn(turn, params.turn as EndedTurn);
  }
}

const isForAnotherThread = (session: Session, { threadId }: Notification["params"]) =>
  Boolean(threadId) && threadId !== session.threadId;

function rememberTurnId(turn: ActiveTurn, params: Notification["params"]) {
  turn.turnId ??= (params.turn as { id?: string } | undefined)?.id ?? null;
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

function rememberError(turn: ActiveTurn, params: Notification["params"]) {
  if (params.willRetry) return;
  turn.error = (params.error as { message?: string } | undefined)?.message ?? "agent_error";
}

type EndedTurn = { id?: string; status?: string; error?: { message?: string } };

function endTurn(turn: ActiveTurn, ended: EndedTurn) {
  const isAnotherTurn = turn.turnId && ended.id && ended.id !== turn.turnId;
  if (isAnotherTurn) return;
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
