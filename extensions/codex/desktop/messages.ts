import { type Notification } from "./codex-app-server.ts";
import { TOOL_OUTPUT_CHARS, codexStep } from "@otter/core/extension-kit";
import { type Session } from "./session.ts";

export type Item = { type?: string; id?: string } & Record<string, unknown>;

export function toolOutput(item: Item): string {
  let text = "";
  if (item.type === "commandExecution") text = String(item.aggregatedOutput ?? "");
  else if (item.type === "mcpToolCall") {
    const error = item.error as { message?: string } | null;
    const result = item.result as { content?: { text?: string }[] } | null;
    text = error?.message ?? (result?.content ?? []).map((c) => c?.text ?? "").join("\n");
  } else if (item.type === "dynamicToolCall") {
    const content = item.contentItems as { text?: string }[] | null;
    text = (content ?? []).map((c) => c?.text ?? "").join("\n");
  } else if (item.type === "fileChange") {
    const changes = item.changes as { path?: string }[] | undefined;
    text = (changes ?? []).map((c) => c.path).join("\n");
  }
  return text.slice(0, TOOL_OUTPUT_CHARS) || "(done)";
}

export function userText(item: Item): string {
  const content = item.content as { type?: string; text?: string }[] | undefined;
  return (content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("\n");
}

export function handleNotification(session: Session, { method, params }: Notification): void {
  const turn = session.turn;
  if (!turn || (params.threadId && params.threadId !== session.threadId)) return;
  const { requestId, emit } = turn;
  switch (method) {
    case "turn/started": {
      const id = (params.turn as { id?: string } | undefined)?.id ?? null;
      turn.turnId ??= id;
      break;
    }
    case "item/agentMessage/delta": {
      const delta = String(params.delta ?? "");
      if (!delta) break;
      turn.text.append(delta);
      break;
    }
    case "item/started": {
      const item = params.item as Item;
      if (item.type === "agentMessage") turn.text.start(item.id);
      const step = codexStep(item);
      if (step) emit({ requestId, type: "tool", id: item.id, step });
      break;
    }
    case "item/completed": {
      const item = params.item as Item;
      if (codexStep(item))
        emit({ requestId, type: "toolResult", id: item.id, output: toolOutput(item) });
      else if (item.type === "agentMessage" && typeof item.text === "string")
        turn.text.snapshot(item.text);
      break;
    }
    case "error": {
      if (params.willRetry) break;
      turn.error = (params.error as { message?: string } | undefined)?.message ?? "agent_error";
      break;
    }
    case "turn/completed": {
      const done = params.turn as {
        id?: string;
        status?: string;
        error?: { message?: string };
      };
      if (turn.turnId && done.id && done.id !== turn.turnId) break;
      if (done.status === "completed") emit({ requestId, type: "done", responseId: null });
      else if (done.status === "interrupted")
        emit({ requestId, type: "error", message: "cancelled" });
      else {
        const message = done.error?.message ?? turn.error;
        emit({
          requestId,
          type: "error",
          message: message ? `agent_error: ${message}` : "agent_error",
        });
      }
      turn.finish();
      break;
    }
    default:
      break;
  }
}
