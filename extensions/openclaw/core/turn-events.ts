import { decodeRow, optionalString, type GatewayEvent, ownValue, stringOf } from "./rows.ts";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";

import { ownsRun, type Turn } from "./run-state.ts";
import { compactionId, isCompaction, receivedIn, runOf } from "./transcript.ts";
import type { Asks } from "./turn-asks.ts";
import type { Steps } from "./turn-steps.ts";

type Payload = Record<string, unknown>;

interface RunLifecycle {
  showedActivity(): void;
  started(runId: string): void;
  ended(yielded: boolean): void;
  failed(message: string): void;
}

const rowOrigin = S.Struct({
  runId: optionalString,
  mirrorOrigin: S.optional(S.Unknown),
  toolOutput: S.optional(S.Struct({ source: S.optional(S.String) })).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  itemId: S.optional(S.Unknown),
  id: S.optional(S.Unknown),
}).pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))));
type RowOrigin = typeof rowOrigin.Type;

const COMPACTION_STREAMS = new Set<unknown>(["compaction", "otter.compaction"]);
const PROVIDER_NOT_SET_UP = /^Auth profile ".*" is not configured for \S+\.$/;

const objectOf = (value: unknown): Payload => Option.getOrUndefined(decodeRow(value)) ?? {};

const startsRun = (event: string, payload: Payload): boolean =>
  event === "agent" && payload.stream === "lifecycle" && objectOf(payload.data).phase === "start";

const toolCallsIn = ({ role, content }: Payload): Payload[] =>
  role === "assistant" && Array.isArray(content)
    ? content.filter((part) => part?.type === "toolCall")
    : [];

const isTurnRow = (turn: Turn, { runId, mirrorOrigin, toolOutput }: RowOrigin): boolean =>
  (!runId || ownsRun(turn, runId)) && !mirrorOrigin && toolOutput?.source !== "provider-response";

function runError(errorMessage: unknown): string {
  const reason = String(errorMessage ?? "The run failed.");
  return `${PROVIDER_NOT_SET_UP.test(reason) ? "refused" : "agent_error"}: ${reason}`;
}

const decodeRowOrigin = S.decodeUnknownSync(rowOrigin);

export function createTurnListener(
  turn: Turn,
  steps: Steps,
  asks: Asks["eventHandlers"],
  run: RunLifecycle,
): (event: GatewayEvent) => void {
  const { requestId, sessionKey } = turn;
  let sessionId: string | undefined;

  const isInSession = (payload: Payload): boolean =>
    payload.sessionKey === undefined
      ? sessionId !== undefined && String(payload.runId ?? "").startsWith(`${sessionId}:`)
      : payload.sessionKey === sessionKey;

  function onCompaction(payload: Payload): void {
    if (!isInSession(payload)) return;
    run.showedActivity();
    const { itemId, phase, completed, willRetry } = objectOf(payload.data);
    const id = compactionId(itemId ?? String(payload.runId ?? ""));
    if (phase === "start") return steps.startCompaction(id);
    if (phase !== "end") return;
    if (completed === true) steps.endCompaction(id);
    else if (willRetry !== true) steps.endCompaction(id, "Context compaction failed");
  }

  function onRow(row: Payload): void {
    const origin = decodeRowOrigin(row.__openclaw);
    if (isCompaction(row)) return steps.endCompaction(compactionId(origin.itemId ?? origin.id));
    const received = receivedIn(row);
    if (received) {
      const { id, text, sender } = received;
      if (id && ownsRun(turn, runOf(row)))
        turn.emit({ requestId, type: "received", id, text, sender });
      return;
    }
    if (!turn.resynced || !isTurnRow(turn, origin)) return;
    run.showedActivity();
    for (const call of toolCallsIn(row))
      steps.start(stringOf(call.id), String(call.name ?? "tool"), call.arguments);
    if (row.role === "toolResult") steps.end(stringOf(row.toolCallId), row.isError === true, row);
  }

  function onItem(item: Payload): void {
    const ended = item.phase === "end";
    if (item.kind === "tool") steps.uses(item.name);
    if (item.kind === "preamble" && typeof item.progressText === "string")
      turn.text.preamble(stringOf(item.itemId), item.progressText, ended);
    else if (item.kind === "tool" && ended && typeof item.toolCallId === "string")
      steps.end(item.toolCallId, item.status === "failed");
  }

  function onTool({ toolCallId, phase, name, args, isError, result }: Payload): void {
    const id = stringOf(toolCallId);
    if (phase === "start") steps.start(id, String(name ?? "tool"), args);
    else if (phase === "result") steps.end(id, isError === true, result);
  }

  const agentStreams: Record<string, (data: Payload) => void> = {
    assistant: (data) => turn.text.assistant(data),
    item: onItem,
    tool: onTool,
  };

  const chatStates: Record<string, (payload: Payload) => void> = {
    delta: (payload) => turn.text.chat(payload),
    final(payload) {
      turn.text.chat(payload, true);
      run.ended(payload.yielded === true);
    },
    aborted: () => turn.finish({ requestId, type: "error", message: "cancelled" }),
    error: ({ errorMessage }) => run.failed(runError(errorMessage)),
  };

  function recordRunEdge(event: string, payload: Payload): void {
    if (typeof payload.runId !== "string") return;
    if (event === "chat" && payload.state === "final") turn.finals.add(payload.runId);
    if (turn.yielded && startsRun(event, payload)) run.started(payload.runId);
  }

  function onRunEvent(event: string, payload: Payload): void {
    recordRunEdge(event, payload);
    if (payload.runId && !ownsRun(turn, payload.runId)) return;
    run.showedActivity();
    if (event === "agent") ownValue(agentStreams, String(payload.stream))?.(objectOf(payload.data));
    if (event === "chat") ownValue(chatStates, String(payload.state))?.(payload);
  }

  return ({ event, payload: received }) => {
    const payload = received ?? {};
    if (event === "agent" && COMPACTION_STREAMS.has(payload.stream)) return onCompaction(payload);
    const onAsk = ownValue(asks, event);
    if (onAsk) return onAsk(turn, payload);
    if (payload.sessionKey !== sessionKey) return;
    sessionId = stringOf(payload.sessionId) ?? sessionId;
    if (event === "session.message") onRow(objectOf(payload.message));
    else onRunEvent(event, payload);
  };
}
