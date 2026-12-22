import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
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
  attempt,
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
  ChatSessionMessage,
  Emit,
} from "@otter/core/extension-kit";

import {
  authHeaders,
  lastReply,
  parseJson,
  readError,
  readSse,
  sessionMessages,
  type Ready,
} from "./http.ts";

/** The gateway sends a keepalive every 10s: silence this long is a dead connection. */
const SILENT_MS = 45_000;
const RECONNECT_MS = [1_000, 3_000, 8_000];

export type Run = {
  requestId: string;
  runId: string;
  sessionId: string;
  ready: Ready;
  emit: Emit;
  /** The last event read: the stream is picked up after it. */
  seq: number;
  text: TextStream;
  stop: AbortController;
  /** Before the run's `done`: what to tell the chat once it has finished (its new title). */
  finishing?: () => Promise<void>;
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
    { requestId: string; runId: string; ready: Ready; emit: Emit; approval: ApprovalRequest }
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

/**
 * Why the app stops following a run that goes on (it quits, Hermes's address changed): the chat
 * picks it up again once it can.
 */
export const LET_GO = "let go";

const RESTARTED = "agent_error: Hermes restarted before it finished this reply.";

const APPROVAL_CHOICES: ApprovalDecision[] = ["once", "session", "always", "deny"];

type RunEvent = Record<string, unknown>;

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
  const id = String(event.request_id ?? "");
  if (!id) return;
  const { requestId, runId, ready, emit } = run;
  const approval: ApprovalRequest = {
    id,
    kind: "command",
    title: "Command approval",
    detail: event.command ? String(event.command) : undefined,
    reason: event.description ? String(event.description) : undefined,
    choices: knownChoices(event.choices),
  };
  runs.pendingApprovals.set(id, { requestId, runId, ready, emit, approval });
  emit({ requestId, type: "approval", approval });
}

function dropAnsweredApprovals({ pendingApprovals }: Runs, run: Run, { request_id }: RunEvent) {
  const isAnswered = (id: string) => !request_id || id === String(request_id);
  for (const [approvalId, { requestId }] of pendingApprovals) {
    if (requestId !== run.requestId || !isAnswered(approvalId)) continue;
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
  "run.completed": (_, { requestId, emit, text }, { output, pending_steer }) => {
    if (isWritten(output)) text.snapshot(output);
    if (isWritten(pending_steer)) emit({ requestId, type: "steerReturned", text: pending_steer });
    return { requestId, type: "done", responseId: null };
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
async function settle(runs: Runs, run: Run): Promise<End | undefined> {
  const { requestId, ready, emit } = run;
  const response = await fetch(`${ready.root}/v1/runs/${encodeURIComponent(run.runId)}`, {
    headers: authHeaders(ready.key),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok && response.status !== 404) throw new Error(await readError(response));
  const status =
    response.status === 404 ? null : ((await response.json()) as Record<string, unknown>);
  const state = String(status?.status ?? "");
  if (state === "queued" || state === "running" || state.startsWith("waiting")) return undefined;
  if (status && state !== "completed")
    return onRunEvent(runs, run, { ...status, event: `run.${state}` });
  if (status && run.seq >= 0) return onRunEvent(runs, run, { ...status, event: "run.completed" });
  // Forgotten by a gateway that restarted since, or never streamed here.
  const reply = lastReply(await sessionMessages(ready, run.sessionId));
  if (!reply.some((m) => m.role === "assistant" && m.text.trim()))
    return { requestId, type: "error", message: RESTARTED };
  emit({ requestId, type: "transcript", messages: reply });
  return { requestId, type: "done", responseId: null };
}

function stream(runs: Runs, run: Run, received: () => void) {
  return attempt(async (signal) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);
    let silence: Fiber.Fiber<void> | undefined;
    const alive = () => {
      silence?.interruptUnsafe();
      silence = runs.activity.after(SILENT_MS, abort);
    };
    try {
      alive();
      const response = await fetch(
        `${run.ready.root}/v1/runs/${encodeURIComponent(run.runId)}/events?last_seq=${run.seq}`,
        {
          headers: { ...authHeaders(run.ready.key), Accept: "text/event-stream" },
          signal: controller.signal,
        },
      );
      if (response.status === 401)
        return { requestId: run.requestId, type: "error", message: "unauthorized" } as const;
      if (response.status === 404) return await settle(runs, run);
      if (!response.ok || !response.body) throw new Error(`http_${response.status}`);
      let end: End | undefined;
      await readSse(
        response.body,
        (_name, json) => {
          if (end || signal.aborted) return;
          const frame = parseJson(json);
          if (!frame) return;
          received();
          if (typeof frame.seq === "number") run.seq = frame.seq;
          end = onRunEvent(runs, run, frame);
        },
        alive,
      );
      if (signal.aborted) return;
      return end ?? (await settle(runs, run));
    } finally {
      silence?.interruptUnsafe();
      signal.removeEventListener("abort", abort);
    }
  });
}

const watchRun = Effect.fn("Hermes.watchRun")(function* (runs: Runs, run: Run) {
  let failures = 0;
  while (true) {
    const end = yield* stream(runs, run, () => {
      failures = 0;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.info("agent", "hermes run stream dropped", {
            requestId: run.requestId,
            error: String(error),
          });
          return undefined;
        }),
      ),
    );
    if (end) return end;
    if (failures === RECONNECT_MS.length) return;
    yield* Effect.sleep(RECONNECT_MS[failures++]);
  }
});

/** A detached run keeps its cursor on the device so the next launch can resume it. */
export async function follow(runs: Runs, run: Run): Promise<void> {
  const { requestId, emit } = run;
  const detached = { requestId, type: "error", message: "detached" } as const;
  if (runs.activity.closed) return emit(detached);
  runs.following.set(requestId, run);
  try {
    const { signal } = run.stop;
    const end = await Effect.runPromise(watchRun(runs, run), { signal }).catch((error: unknown) => {
      if (!signal.aborted) throw error;
      return signal.reason === LET_GO
        ? undefined
        : ({ requestId, type: "error", message: "cancelled" } as const);
    });
    if (!end || runs.activity.closed) return emit(detached);
    if (end.type === "done") await run.finishing?.().catch(() => {});
    emit(end);
    await forgetRun(runs.agent, requestId);
  } finally {
    if (runs.following.get(requestId) === run) runs.following.delete(requestId);
    dropApprovals(runs, requestId);
  }
}

export function newRun(
  requestId: string,
  runId: string,
  sessionId: string,
  ready: Ready,
  emit: Emit,
): Run {
  return {
    requestId,
    runId,
    sessionId,
    ready,
    emit,
    seq: -1,
    text: new TextStream(requestId, emit),
    stop: new AbortController(),
  };
}

/** POST /v1/runs into the session; its id. The request id makes sending it twice start it once. */
export async function startRun(
  ready: Ready,
  requestId: string,
  sessionId: string,
  input: string | unknown[],
  modelFields: Record<string, unknown>,
  instructions?: string,
): Promise<{ runId: string } | { error: string }> {
  const response = await fetch(`${ready.root}/v1/runs`, {
    signal: ready.signal,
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
    const message = await readError(response);
    logger.info("agent", "hermes run rejected", { requestId, status: response.status, message });
    return {
      error: response.status === 429 ? `agent_error: ${message}` : `http_${response.status}`,
    };
  }
  const body = (await response.json()) as { run_id?: string };
  if (!body.run_id) return { error: "agent_error: Hermes started no run." };
  return { runId: body.run_id };
}

/** The reply so far, for a run another device started or one this device lost track of. */
export async function replyOf(ready: Ready, sessionId: string): Promise<ChatSessionMessage[]> {
  return lastReply(await sessionMessages(ready, sessionId));
}
