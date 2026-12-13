import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { TOOL_OUTPUT_CHARS, claudeStep } from "@otter/core/extension-kit";
import { type Session } from "./session.ts";

const STEER_SETTLE_MS = 2_000;

export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((b) => (b && typeof b === "object" && "text" in b ? String(b.text) : ""))
      .join("\n");
  return "";
}

export function handleMessage(session: Session, message: SDKMessage): void {
  const turn = session.turn;
  if (!turn || session.closed) return;
  const { requestId, emit } = turn;
  if (turn.settle && (message.type === "stream_event" || message.type === "assistant")) {
    turn.settle.interruptUnsafe();
    turn.settle = null;
    turn.text.start();
  }
  switch (message.type) {
    case "stream_event": {
      if (message.parent_tool_use_id) break;
      const event = message.event as {
        type: string;
        content_block?: { type?: string; text?: string };
        delta?: { type?: string; text?: string };
      };
      if (event.type === "message_start") turn.text.start();
      else if (event.type === "content_block_start" && event.content_block?.type === "text") {
        turn.text.append(event.content_block.text ?? "");
      } else if (
        event.type === "content_block_delta" &&
        event.delta?.type === "text_delta" &&
        event.delta.text
      ) {
        turn.text.append(event.delta.text);
      }
      break;
    }
    case "assistant": {
      if (message.parent_tool_use_id) break;
      const content = (message.message as { content?: unknown[] }).content ?? [];
      const text = content
        .flatMap((block) => {
          const b = block as { type?: string; text?: string };
          return b.type === "text" && b.text ? [b.text] : [];
        })
        .join("");
      turn.text.snapshot(text);
      for (const block of content as {
        type?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
        text?: string;
      }[]) {
        if (block.type === "tool_use" && block.name) {
          const step = claudeStep(block.name, block.input ?? {});
          if (step) emit({ requestId, type: "tool", id: block.id, step });
          else if (block.id) session.hiddenTools.add(block.id);
        }
      }
      turn.text.start();
      break;
    }
    case "user": {
      if (message.parent_tool_use_id) break;
      const content = (message.message as { content?: unknown }).content;
      if (!Array.isArray(content)) break;
      for (const block of content as {
        type?: string;
        tool_use_id?: string;
        content?: unknown;
        is_error?: boolean;
      }[]) {
        if (block.type !== "tool_result") continue;
        if (block.tool_use_id && session.hiddenTools.delete(block.tool_use_id)) continue;
        const text = resultText(block.content).slice(0, TOOL_OUTPUT_CHARS);
        emit({
          requestId,
          type: "toolResult",
          id: block.tool_use_id,
          output: text || (block.is_error ? "(failed)" : "(done)"),
        });
      }
      break;
    }
    case "result": {
      const result = message as {
        subtype: string;
        is_error?: boolean;
        result?: string;
        errors?: string[];
        terminal_reason?: string;
      };
      if (
        turn.steers > 0 &&
        (result.terminal_reason === "aborted_streaming" ||
          result.terminal_reason === "aborted_tools")
      )
        break;
      if (result.subtype === "success" && !result.is_error) {
        // Steered: Claude either folded the steer into this result or answers
        // it next with its own. Give it a moment before closing the turn.
        if (turn.steers > 0) {
          turn.steers -= 1;
          turn.settle?.interruptUnsafe();
          turn.settle = session.activity.after(STEER_SETTLE_MS, () => {
            turn.settle = null;
            emit({ requestId, type: "done", responseId: null });
            turn.finish();
          });
          break;
        }
        turn.settle?.interruptUnsafe();
        emit({ requestId, type: "done", responseId: null });
      } else {
        const text =
          (result.errors ?? []).filter((e) => !e.startsWith("[ede_diagnostic]")).join("\n") ||
          result.result ||
          "";
        const interrupted = /interrupt|aborted/i.test(text);
        emit({
          requestId,
          type: "error",
          message: interrupted ? "cancelled" : text ? `agent_error: ${text}` : "agent_error",
        });
      }
      turn.finish();
      break;
    }
    default:
      break;
  }
}
