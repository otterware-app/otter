import { z } from "zod";
import { contentBlocks, toolResultText, stepUnlessHidden, type Block } from "./blocks.ts";
import type { ActiveTurn, Session } from "./session.ts";

const STEER_SETTLE_MS = 2_000;

const text = z.string().optional().catch(undefined);
const part = z.object({ type: text, text }).optional().catch(undefined);
const streamEvent = z.object({ type: text, content_block: part, delta: part });
const frame = z.object({
  type: z.string(),
  parent_tool_use_id: text,
  event: streamEvent.optional().catch(undefined),
  message: z.unknown().optional(),
  terminal_reason: text,
  subtype: text,
  is_error: z.boolean().catch(false),
  errors: z.array(z.string()).optional().catch(undefined),
  result: text,
});
type Message = z.infer<typeof frame>;
export function handleMessage(session: Session, value: unknown): void {
  const { turn } = session;
  if (!turn || session.closed) return;
  const message = frame.safeParse(value).data;
  if (!message) return;
  const isAnswering = message.type === "stream_event" || message.type === "assistant";
  if (isAnswering) keepOpenForSteer(turn);
  if (message.parent_tool_use_id) return;
  switch (message.type) {
    case "stream_event":
      if (message.event) streamText(turn, message.event);
      return;
    case "assistant":
      return showAnswer(session, turn, contentBlocks(message.message));
    case "user":
      return showToolResults(session, turn, contentBlocks(message.message));
    case "result":
      return handleResult(session, turn, message);
  }
}

function keepOpenForSteer(turn: ActiveTurn) {
  if (!turn.settle) return;
  turn.settle.interruptUnsafe();
  turn.settle = null;
  turn.text.start();
}

function streamText({ text }: ActiveTurn, event: z.infer<typeof streamEvent>) {
  if (event.type === "message_start") text.start();
  else if (event.type === "content_block_start" && event.content_block?.type === "text")
    text.append(event.content_block.text ?? "");
  else if (event.type === "content_block_delta" && event.delta?.type === "text_delta") {
    if (event.delta.text) text.append(event.delta.text);
  }
}

function showAnswer({ hiddenTools }: Session, turn: ActiveTurn, blocks: Block[]) {
  const texts = blocks.filter((block) => block.type === "text").map((block) => block.text ?? "");
  turn.text.snapshot(texts.join(""));
  for (const block of blocks) {
    const step = stepUnlessHidden(block, hiddenTools);
    if (step) turn.emit({ requestId: turn.requestId, type: "tool", id: block.id, step });
  }
  turn.text.start();
}

function showToolResults({ hiddenTools }: Session, turn: ActiveTurn, blocks: Block[]) {
  for (const block of blocks) {
    if (block.type !== "tool_result") continue;
    const isHidden = block.tool_use_id && hiddenTools.delete(block.tool_use_id);
    if (isHidden) continue;
    turn.emit({
      requestId: turn.requestId,
      type: "toolResult",
      id: block.tool_use_id,
      output: toolResultText(block) || (block.is_error ? "(failed)" : "(done)"),
    });
  }
}

const abortedBySteer = (turn: ActiveTurn, { terminal_reason }: Message) =>
  turn.steers > 0 &&
  (terminal_reason === "aborted_streaming" || terminal_reason === "aborted_tools");

function handleResult(session: Session, turn: ActiveTurn, result: Message) {
  if (abortedBySteer(turn, result)) return;
  const succeeded = result.subtype === "success" && !result.is_error;
  if (!succeeded) return failTurn(turn, result);
  if (turn.steers > 0) return finishUnlessSteerIsAnswered(session, turn);
  turn.settle?.interruptUnsafe();
  completeTurn(turn);
}

function finishUnlessSteerIsAnswered({ activity }: Session, turn: ActiveTurn) {
  turn.steers -= 1;
  turn.settle?.interruptUnsafe();
  turn.settle = activity.after(STEER_SETTLE_MS, () => {
    turn.settle = null;
    completeTurn(turn);
  });
}

function completeTurn(turn: ActiveTurn) {
  turn.emit({ requestId: turn.requestId, type: "done", responseId: null });
  turn.finish();
}

function failTurn(turn: ActiveTurn, result: Message) {
  turn.emit({ requestId: turn.requestId, type: "error", message: errorMessage(result) });
  turn.finish();
}

function errorMessage(result: { errors?: string[]; result?: string }): string {
  const errors = (result.errors ?? []).filter((error) => !error.startsWith("[ede_diagnostic]"));
  const text = errors.join("\n") || result.result;
  if (!text) return "agent_error";
  return /interrupt|aborted/i.test(text) ? "cancelled" : `agent_error: ${text}`;
}
