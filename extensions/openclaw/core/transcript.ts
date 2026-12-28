import { openClawStep, type ChatSessionMessage, type ToolStep } from "@otter/core/extension-kit";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { openClawMessageText as textOf } from "./openclaw-stream.ts";
import {
  isRequest,
  isTaskPrompt,
  isYours,
  senderOf,
  sendKeyOf,
  steeredRun,
  stringOf,
} from "./rows.ts";

/** Tools the chat doesn't show as steps: a yield is the turn waiting, not something it did. */
export const UNSHOWN_TOOLS = new Set(["sessions_yield"]);

export const COMPACTION: ToolStep = { kind: "tool", title: "Compacting context", compaction: true };

/** The row a compaction leaves in the session: OpenClaw's own, or Codex's. */
export const isCompaction = (row: Record<string, unknown>) =>
  (row.__openclaw as { kind?: unknown } | undefined)?.kind === "compaction" ||
  row.customType === "openclaw.context-compaction";

/** A compaction is known by its item, the same in its events and its row. */
export const compactionId = (item: unknown) => `compaction:${String(item)}`;

export const MESSAGE_TOOL = "message";

const decodeSend = S.decodeUnknownOption(
  S.Struct({
    action: S.Literal("send"),
    message: S.String,
    final: S.optional(S.Unknown),
  }),
);
const decodeSent = S.decodeUnknownOption(
  S.fromJsonString(S.Struct({ to: S.String, deliveryStatus: S.Literal("sent") })),
);

/**
 * What the agent told you with its message tool rather than in its reply, as it does when a helper
 * it waited on wakes it. The gateway keeps no other copy of what it sends to the chat it's in.
 */
export function saidHere(
  sessionKey: string | undefined,
  name: unknown,
  args: unknown,
  output: string,
): { text: string; final: boolean } | undefined {
  if (name !== MESSAGE_TOOL || !sessionKey) return undefined;
  const to = Option.getOrUndefined(decodeSent(output))?.to;
  if (to !== `chat:${sessionKey}`) return undefined;
  const send = Option.getOrUndefined(decodeSend(args));
  const text = send?.message.trim();
  return text ? { text, final: send?.final === true } : undefined;
}

/** The run a message tool's copy (`[outbound-delivery:]<run>:message-tool:…`) is of. */
export const copiedRun = (row: Record<string, unknown> | undefined) => {
  const key = (row?.__openclaw as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
  return /^(?:outbound-delivery:)?(.+?):message-tool:/.exec(String(key))?.[1];
};

const callsIn = (messages: Record<string, unknown>[]) =>
  new Map(
    messages.flatMap((m) =>
      m.role === "assistant" && Array.isArray(m.content)
        ? (m.content as Record<string, unknown>[])
            .filter((part) => part.type === "toolCall")
            .map((part) => [part.id, part] as const)
        : [],
    ),
  );

/** Whether a run ended by sending you its answer: the gateway can still call it failed for not writing one. */
export function answeredHere(messages: Record<string, unknown>[], sessionKey: string): boolean {
  const calls = callsIn(messages);
  return messages.some(
    (m) =>
      m.role === "toolResult" &&
      saidHere(sessionKey, m.toolName, calls.get(m.toolCallId)?.arguments, textOf(m))?.final,
  );
}

/** `sessionKey`: the chat's own, to know what was sent to it. */
export function transcript(
  messages: Record<string, unknown>[],
  sessionKey?: string,
): ChatSessionMessage[] {
  const calls = callsIn(messages);
  const unshown = new Set(
    messages.flatMap((m) => {
      const meta = m.__openclaw as { toolOutput?: { source?: string } } | undefined;
      if (m.role === "toolResult" && meta?.toolOutput?.source === "provider-response")
        return [m.toolCallId];
      if (m.role !== "assistant" || !Array.isArray(m.content)) return [];
      return (m.content as Record<string, unknown>[])
        .filter((part) => part.type === "toolCall" && UNSHOWN_TOOLS.has(String(part.name)))
        .map((part) => part.id);
    }),
  );
  const sentIn = (m: Record<string, unknown>) =>
    saidHere(sessionKey, m.toolName, calls.get(m.toolCallId)?.arguments, textOf(m));
  // Its copy can come before the tool's result.
  const said = new Set(
    messages.flatMap((m) => {
      const sent = m.role === "toolResult" ? sentIn(m) : undefined;
      return sent ? [`${String(runOf(m))}:${sent.text}`] : [];
    }),
  );
  return messages.flatMap((m): ChatSessionMessage[] => {
    if (isCompaction(m)) return [{ role: "assistant", text: "", toolCalls: [COMPACTION] }];
    const received = receivedIn(m);
    if (received) {
      const run = isRequest(m) ? stringOf(runOf(m)) : undefined;
      return [{ role: "system", ...received, ...(run ? { run } : { steered: true }) }];
    }
    if (m.role === "user") return isYours(m) ? [{ role: "user", text: textOf(m) }] : [];
    if (m.role === "toolResult") {
      if (unshown.has(m.toolCallId)) return [];
      const text = textOf(m);
      const sent = sentIn(m);
      return [
        { role: "tool", text, toolName: String(m.toolName ?? "") },
        ...(sent ? [{ role: "assistant" as const, text: sent.text }] : []),
      ];
    }
    if (m.role !== "assistant") return [];
    const toolCalls = (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [])
      .filter((part) => part.type === "toolCall" && !unshown.has(part.id))
      .map((part) => openClawStep(String(part.name ?? "tool"), part.arguments));
    const text = isDelivery(m) ? withoutInspectLink(textOf(m)) : textOf(m);
    if (!text && toolCalls.length === 0) return [];
    if (isDelivery(m) && said.has(`${copiedRun(m)}:${text.trim()}`)) return [];
    return [{ role: "assistant", text, ...(toolCalls.length > 0 ? { toolCalls } : {}) }];
  });
}

/** The envelope the gateway puts around such a message for the model: source keys and instructions. */
const ENVELOPE = /^\[(?:Inter-session message|Spawning-parent assignment)\]/;

/** What a row says someone else sent the agent: only that something came when it's in its envelope. */
export function receivedIn(row: Record<string, unknown>) {
  const sender = senderOf(row);
  if (!sender) return undefined;
  const id = stringOf((row.__openclaw as { id?: unknown } | undefined)?.id);
  const sent = textOf(row);
  const text = (isTaskPrompt(row) ? withoutPreamble(sent) : sent).trim();
  return { ...(id && { id }), text: ENVELOPE.test(text) ? "" : text, sender };
}

/** A scheduled task's prompt, without what the scheduler adds for unattended runs. */
export const withoutPreamble = (text: string) => text.split(/\nCurrent time: /)[0];

const MAX_TOOL_OUTPUT = 20_000;

/** A tool result's text (a `tool` event's `result`, or a transcript row). */
export function toolOutput(result: unknown): string {
  const text = (typeof result === "string" ? result : textOf(result)).trim();
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}…` : text;
}

/** What OpenClaw wrote into a session as delivered to a channel (a cron job's announce, the message tool), not by a run. */
const DELIVERED_MODELS = new Set(["delivery-mirror", "automation-result"]);

/**
 * A row's run; a delivery, which no run wrote, is a run of its own: `delivery:<row id>`. What
 * another session sent is in its run before the gateway writes that there.
 */
export const runOf = (row: Record<string, unknown>) => {
  const meta = row.__openclaw as { runId?: unknown; id?: unknown } | undefined;
  if (meta?.runId !== undefined) return meta.runId;
  if (row.role === "assistant" && DELIVERED_MODELS.has(String(row.model)) && meta?.id)
    return `delivery:${String(meta.id)}`;
  if (isRequest(row)) return sendKeyOf(row);
  return steeredRun(row);
};

const isNoticeMirror = S.is(
  S.Struct({ openclawDeliveryMirror: S.Struct({ kind: S.Literal("plugin-notice") }) }),
);

/** What the gateway or one of its plugins wrote itself (an automation it paused), not the agent. */
export const isNotice = (row: Record<string, unknown> | undefined) =>
  row !== undefined && isNoticeMirror(row);

export const isDelivery = (row: Record<string, unknown>) =>
  String(runOf(row)).startsWith("delivery:");

/** What was said in a call, which no run wrote: the chat has it from the call itself. */
export const isSpoken = (row: Record<string, unknown>) =>
  String((row.__openclaw as { id?: unknown } | undefined)?.id).startsWith("voice:");

/** A cron job's announce ends with a link to the run in the gateway's own UI, which needs its own login. */
const withoutInspectLink = (text: string) =>
  text.replace(/\n+Inspect: https?:\/\/\S+\/cron\/\S+\s*$/, "");
