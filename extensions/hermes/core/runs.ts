import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Schedule from "effect/Schedule";
import { forgetRun } from "./saved-runs.ts";
/**
 * A turn is a run on the gateway (POST /v1/runs into the chat's session), followed over its event
 * stream (GET /v1/runs/{id}/events), which replays from any event. The run belongs to Hermes, not
 * the app: a dropped connection is followed again from where it was, and a run the app quit during
 * is picked up on the next launch (the run's id is kept on the device until it ends).
 */

import {
  hermesStep,
  logger,
  evaluate,
  agentActivity,
  type AgentActivity,
  TextStream,
  TOOL_OUTPUT_CHARS,
} from "@otter/core/extension-kit";
import type {
  AgentId,
  ApprovalDecision,
  ApprovalRequest,
  ChatEvent,
  Emit,
} from "@otter/core/extension-kit";

import {
  authHeaders,
  rawMessages,
  toMessage,
  answer,
  field,
  request,
  readError,
  refusal,
  readSse,
  type Ready,
} from "./http.ts";

const startedRun = S.Struct({ run_id: field });
const readStartedRun = S.decodeUnknownEffect(startedRun);

/** The gateway sends a keepalive every 10s: silence this long is a dead connection. */
const SILENT_MS = 45_000;
const RECONNECT_MS = [1_000, 3_000, 8_000];

export type Run = {
  requestId: string;
  runId: string;
  sessionId: string;
  after?: number;
  ready: Ready;
  emit: Emit;
  /** The last event read: the stream is picked up after it. */
  seq: number;
  text: TextStream;
  stop: Deferred.Deferred<End | undefined>;
  /** Before the run's `done`: what to tell the chat once it has finished (its new title). */
  finishing?: Effect.Effect<void, Error>;
};

/** How a run ended, as its last event. */
type End = Extract<ChatEvent, { type: "done" | "error" }>;

/** One agent's runs: those this device follows, and the approvals they wait on. */
export type Runs = {
  agent: AgentId;
  activity: AgentActivity;
  following: Map<string, Run>;
  pendingApprovals: Map<
    string,
    {
      requestId: string;
      runId: string;
      ready: Ready;
      emit: Emit;
      approval: ApprovalRequest;
      wireId: string | number;
      generation?: number;
    }
  >;
};

export const newRuns = (agent: AgentId): Runs => ({
  agent,
  activity: agentActivity(),
  following: new Map(),
  pendingApprovals: new Map(),
});

export function dropApprovals(runs: Runs, requestId: string): void {
  for (const [approvalId, pending] of runs.pendingApprovals) {
    if (pending.requestId !== requestId) continue;
    runs.pendingApprovals.delete(approvalId);
    pending.emit({ requestId, type: "approvalResolved", approvalId });
  }
}

const RESTARTED = "agent_error: Hermes restarted before it finished this reply.";

const APPROVAL_CHOICES: ApprovalDecision[] = ["once", "session", "always", "deny"];

const runEvent = S.Struct({
  event: field,
  seq: S.optional(S.Finite).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  status: field,
  tool_call_id: S.optional(S.Unknown),
  preview: S.optional(S.Unknown),
  request_id: S.optional(S.Union([S.String, S.Number])).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  prompt_id: field,
  execution_generation: S.optional(S.Int),
  command: field,
  description: field,
  choices: S.optional(S.Unknown),
  delta: field,
  already_streamed: S.optional(S.Boolean).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  text: field,
  tool: field,
  tool_name: field,
  error: S.optional(S.Unknown),
  output: field,
  pending_steer: field,
  turn_exit_reason: field,
});
const readRunEvent = S.decodeUnknownEffect(runEvent);
const readEvent = S.decodeUnknownOption(runEvent);
type RunEvent = typeof runEvent.Type;

type EventHandler = (runs: Runs, run: Run, event: RunEvent) => End | void;

const errorEnd = ({ requestId }: Run, message: string): End => ({
  requestId,
  type: "error",
  message,
});

const toolCallId = ({ tool_call_id }: RunEvent) =>
  tool_call_id ? { id: String(tool_call_id) } : {};

function showToolResult({ requestId, emit }: Run, event: RunEvent, failed: boolean) {
  const preview = String(event.preview ?? "").slice(0, TOOL_OUTPUT_CHARS);
  emit({
    requestId,
    type: "toolResult",
    ...toolCallId(event),
    output: preview || (failed ? "(failed)" : "(done)"),
  });
}

function knownChoices(choices: unknown): ApprovalDecision[] {
  if (!Array.isArray(choices)) return APPROVAL_CHOICES;
  return choices.filter((choice) => APPROVAL_CHOICES.includes(choice));
}

function askApproval(runs: Runs, run: Run, event: RunEvent) {
  const wireId = event.prompt_id ?? event.request_id;
  if (wireId === undefined || wireId === "") return;
  const id = String(wireId);
  const { requestId, runId, ready, emit } = run;
  const approval: ApprovalRequest = {
    id,
    kind: "command",
    title: "Command approval",
    detail: event.command ? String(event.command) : undefined,
    reason: event.description ? String(event.description) : undefined,
    choices: knownChoices(event.choices),
  };
  runs.pendingApprovals.set(id, {
    requestId,
    runId,
    ready,
    emit,
    approval,
    wireId,
    generation: event.execution_generation,
  });
  emit({ requestId, type: "approval", approval });
}

function dropAnsweredApprovals({ pendingApprovals }: Runs, run: Run, event: RunEvent) {
  const answered = String(event.prompt_id ?? event.request_id ?? "");
  if (!answered && event.event === "approval.settled") return;
  for (const [approvalId, { requestId }] of pendingApprovals) {
    if (requestId !== run.requestId || (answered && answered !== approvalId)) continue;
    pendingApprovals.delete(approvalId);
    run.emit({ requestId, type: "approvalResolved", approvalId });
  }
}

const isWritten = (text: unknown): text is string => typeof text === "string" && !!text.trim();

const EVENT_HANDLERS: Record<string, EventHandler> = {
  "message.delta": (_, { text }, { delta }) => text.append(String(delta ?? "")),
  "message.interim": (_, { text }, event) => {
    if (!event.already_streamed) text.snapshot(String(event.text ?? "").trim());
    text.start();
  },
  "tool.started": (_, { requestId, emit, text }, event) => {
    const name = String(event.tool ?? event.tool_name ?? "tool");
    text.start();
    emit({
      requestId,
      type: "tool",
      ...toolCallId(event),
      step: hermesStep(name, event.preview),
    });
  },
  "tool.completed": (_, run, event) => showToolResult(run, event, event.error === true),
  "tool.failed": (_, run, event) => showToolResult(run, event, true),
  "approval.request": askApproval,
  "approval.responded": dropAnsweredApprovals,
  "approval.settled": dropAnsweredApprovals,
  "run.completed": (_, { requestId, emit, text }, { output, pending_steer }) => {
    if (isWritten(output)) text.snapshot(output);
    if (isWritten(pending_steer)) emit({ requestId, type: "steerReturned", text: pending_steer });
    return { requestId, type: "done", responseId: null } as const;
  },
  "run.failed": (_, run, { error, turn_exit_reason }) => {
    const reason = String(error || turn_exit_reason || "");
    return errorEnd(run, reason ? `agent_error: ${reason}` : "agent_error");
  },
  "run.cancelled": (_, run) => errorEnd(run, "cancelled"),
  "run.interrupted": (_, run) => errorEnd(run, RESTARTED),
};

/** One of the run's events; how the run ended, once it says (for the caller to emit). */
export function onRunEvent(runs: Runs, run: Run, event: RunEvent): End | undefined {
  const name = String(event.event ?? "");
  if (!Object.hasOwn(EVENT_HANDLERS, name)) return undefined;
  return EVENT_HANDLERS[name]!(runs, run, event) ?? undefined;
}

/**
 * The run as the gateway records it, once its stream is gone: how it ended, or nothing while it
 * goes on. A reply first read now (a run picked up again) comes from the session, tool steps and all.
 */
export const settle = Effect.fnUntraced(function* (runs: Runs, run: Run) {
  const { requestId, ready, emit } = run;
  const status = yield* Effect.gen(function* () {
    const response = yield* request(`${ready.root}/v1/runs/${encodeURIComponent(run.runId)}`, {
      headers: authHeaders(ready.key),
    });
    if (response.status === 404) return null;
    if (!response.ok) return yield* refusal(response, yield* readError(response));
    return yield* answer(response, readRunEvent);
  }).pipe(Effect.timeout(10_000));
  const state = String(status?.status ?? "");
  if (state === "queued" || state === "running" || state.startsWith("waiting")) return undefined;
  if (status && state !== "unknown" && state !== "completed")
    return onRunEvent(runs, run, { ...status, event: `run.${state}` });
  if (status && state === "completed" && run.seq >= 0)
    return onRunEvent(runs, run, { ...status, event: "run.completed" });
  // Forgotten by a gateway that restarted since, or never streamed here.
  const reply = yield* replyOf(ready, run.sessionId, state === "completed" ? null : run.after);
  if (!reply) return { requestId, type: "error", message: RESTARTED } as const;
  emit({ requestId, type: "transcript", messages: reply });
  return { requestId, type: "done", responseId: null } as const;
});

const stream = Effect.fnUntraced(function* (runs: Runs, run: Run, received: () => void) {
  const open = request(
    `${run.ready.root}/v1/runs/${encodeURIComponent(run.runId)}/events?last_seq=${run.seq}`,
    { headers: { ...authHeaders(run.ready.key), Accept: "text/event-stream" } },
  );
  let end: End | undefined;
  yield* readSse(open, SILENT_MS, readEvent).pipe(
    Stream.runForEachWhile((frame) =>
      evaluate(() => {
        received();
        if (frame.seq !== undefined) run.seq = frame.seq;
        end = onRunEvent(runs, run, frame);
        return !end;
      }),
    ),
    Effect.catchTag("StreamRefused", ({ status }) => {
      if (status === 404) return Effect.void;
      if (status === 401) {
        end = errorEnd(run, "unauthorized");
        return Effect.void;
      }
      return Effect.fail(new Error(`http_${status}`));
    }),
  );
  return end ?? (yield* settle(runs, run));
});

const watchRun = Effect.fn("Hermes.watchRun")(function* (runs: Runs, run: Run) {
  let failures = 0;
  const reconnect = Schedule.forever.pipe(
    Schedule.while(() => failures < RECONNECT_MS.length),
    Schedule.addDelay(() => Effect.sync(() => RECONNECT_MS[failures++])),
  );
  return yield* stream(runs, run, () => {
    failures = 0;
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        logger.info("agent", "hermes run stream dropped", { requestId: run.requestId });
        return undefined;
      }),
    ),
    Effect.repeat({ while: (end) => !end, schedule: reconnect }),
  );
});

/** A detached run keeps its cursor on the device so the next launch can resume it. */
export const follow = Effect.fnUntraced(function* (runs: Runs, run: Run) {
  const { requestId, emit } = run;
  const detached = errorEnd(run, "detached");
  if (runs.activity.closed) return emit(detached);
  runs.following.set(requestId, run);
  try {
    const end = yield* Effect.raceFirst(watchRun(runs, run), Deferred.await(run.stop));
    if (!end || runs.activity.closed) return emit(detached);
    if (end.type === "done" && run.finishing) yield* run.finishing.pipe(Effect.ignore);
    emit(end);
    yield* forgetRun(runs.agent, requestId);
  } finally {
    if (runs.following.get(requestId) === run) runs.following.delete(requestId);
    dropApprovals(runs, requestId);
  }
});

export function newRun(
  requestId: string,
  runId: string,
  sessionId: string,
  ready: Ready,
  emit: Emit,
  after?: number,
): Run {
  return {
    after,
    requestId,
    runId,
    sessionId,
    ready,
    emit,
    seq: -1,
    text: new TextStream(requestId, emit),
    stop: Deferred.makeUnsafe<End | undefined>(),
  };
}

/** POST /v1/runs into the session; its id. The request id makes sending it twice start it once. */
export const startRun = Effect.fnUntraced(function* (
  ready: Ready,
  requestId: string,
  sessionId: string,
  input: string | unknown[],
  modelFields: Record<string, unknown>,
  instructions?: string,
) {
  const response = yield* request(`${ready.root}/v1/runs`, {
    method: "POST",
    headers: { ...authHeaders(ready.key, true), "Idempotency-Key": requestId },
    body: JSON.stringify({
      input: typeof input === "string" ? input : [{ role: "user", content: input }],
      session_id: sessionId,
      ...modelFields,
      ...(instructions ? { instructions } : {}),
    }),
  });
  if (response.status === 401) return { error: "unauthorized" };
  if (response.status === 404) return { error: "session_not_found" };
  if (!response.ok) {
    const message = yield* readError(response);
    logger.info("agent", "hermes run rejected", { requestId, status: response.status });
    return {
      error: response.status === 429 ? `agent_error: ${message}` : `http_${response.status}`,
    };
  }
  const body = yield* answer(response, readStartedRun);
  if (!body.run_id) return { error: "agent_error: Hermes started no run." };
  return { runId: body.run_id };
});

/** Hermes can accept a run before the user row is durable. Never replay an earlier turn. */
const replyOf = Effect.fnUntraced(function* (
  ready: Ready,
  sessionId: string,
  after: number | null | undefined,
) {
  // A confirmed completion needs no boundary. An unknown run without one cannot be attributed.
  if (after === undefined) return;
  const rows = yield* rawMessages(ready, sessionId, 500);
  const user = rows.findLastIndex((row) => row.role === "user");
  if (user < 0 || (after !== null && (rows[user].id ?? 0) <= after)) return;
  const reply = rows
    .slice(user + 1)
    .map(toMessage)
    .filter((m) => m.role !== "system");
  const last = reply.at(-1);
  if (last?.role === "assistant" && !last.toolCalls?.length && last.text.trim()) return reply;
});
