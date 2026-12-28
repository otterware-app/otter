import { rowSchema, rowList, decodeRow, isRequest, sendKeyOf } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Deferred from "effect/Deferred";
import { read, readChatHistory, type GatewayFailure, type Gateway } from "./gateway.ts";

import * as Effect from "effect/Effect";
import { OperationFailed } from "@otter/contracts/failures";
import {
  type ApprovalDecision,
  type ChatEvent,
  type ChatSessionMessage,
  type Emit,
} from "@otter/core/extension-kit";
import { OpenClawText, openClawMessageText as textOf } from "./openclaw-stream.ts";
import { answeredHere, runOf, isSpoken, isDelivery, transcript } from "./transcript.ts";

export type Turn = {
  requestId: string;
  sessionKey: string;
  runId: string;
  /**
   * The runs its steers started: a steer the runtime takes mid-turn joins
   * the run, one it can't runs after it, under its own id. The turn lasts
   * until they're all over.
   */
  steers: Set<string>;
  /**
   * The run handed off with `sessions_yield`: the turn waits for the run
   * its subagents' or background commands' completion starts, which joins it.
   */
  yielded: boolean;
  /** The subagents its run started, each by its label when it has one: what it waits on once it yields. */
  spawned: (string | null)[];
  /** Settling: a run that starts now is the agent's own, not this turn's. */
  ending: boolean;
  /** Its runs that are over. */
  finals: Set<string>;
  gateway: Gateway;
  emit: Emit;
  text: OpenClawText;
  resynced: boolean;
  sessionApprovals: boolean;
  descendants: Map<string, Effect.Effect<boolean>>;
  toolCalls: Deferred.Deferred<void>;
  finish: (event: ChatEvent) => void;
};

/** A run the agent started on its own (a completion it was woken for, a cron job) is followed as `run:<id>`. */
export const AGENT_RUN = "run:";

export const DECISIONS: Record<ApprovalDecision, string> = {
  once: "allow-once",
  session: "allow-once",
  always: "allow-always",
  deny: "deny",
};

export const CHOICES: Record<string, ApprovalDecision> = {
  "allow-once": "once",
  "allow-always": "always",
  deny: "deny",
};

export function newTurn(requestId: string, sessionKey: string, gateway: Gateway, emit: Emit): Turn {
  return {
    requestId,
    sessionKey,
    runId: requestId.startsWith(AGENT_RUN) ? requestId.slice(AGENT_RUN.length) : requestId,
    steers: new Set(),
    yielded: false,
    spawned: [],
    ending: false,
    finals: new Set(),
    gateway,
    emit,
    text: new OpenClawText(requestId, emit),
    resynced: false,
    sessionApprovals: false,
    descendants: new Map(),
    toolCalls: Deferred.makeUnsafe<void>(),
    finish: () => {},
  };
}

export const ownsRun = (turn: Turn, runId: unknown) =>
  runId === turn.runId || (typeof runId === "string" && turn.steers.has(runId));

/** Whether the rows end with an accepted `sessions_yield`: the run's continuation hasn't come yet. */
export function waitingOnYield(rows: Record<string, unknown>[]): boolean {
  const at = rows.findLastIndex(
    (m) =>
      m.role === "toolResult" && m.toolName === "sessions_yield" && /"yielded"/.test(textOf(m)),
  );
  if (at < 0) return false;
  const run = runOf(rows[at]);
  return rows.slice(at + 1).every((m) => m.role === "assistant" && runOf(m) === run && !textOf(m));
}

export type RunState = {
  found: boolean;
  messages: ChatSessionMessage[];
  /** Runs going in the session: the turn's, or (while it waits on a yield) its continuation. */
  active: string[];
  waiting: boolean;
  spawned: (string | null)[];
  /** It sent its answer with the message tool. */
  answered: boolean;
  /** What the gateway wrote for you when the run ended before it could answer. */
  failure?: string;
};

/** A subagent a tool call starts, by its label when it has one. */
export const spawnedBy = (name: unknown, args: unknown): (string | null)[] => {
  if (name !== "sessions_spawn") return [];
  const label = Option.getOrUndefined(decodeRow(args))?.label;
  return [typeof label === "string" && label ? label : null];
};

const decodeParts = S.decodeUnknownSync(
  rowList.pipe(S.catchDecoding(() => Effect.succeed(Option.some([])))),
);

/** The subagents the last run in the rows started: what a turn that yielded there waits on. */
export function spawnedIn(rows: Record<string, unknown>[]): (string | null)[] {
  const run = rows.length > 0 ? runOf(rows[rows.length - 1]) : undefined;
  return rows
    .filter((m) => m.role === "assistant" && runOf(m) === run && Array.isArray(m.content))
    .flatMap((m) => decodeParts(m.content))
    .filter((part) => part.type === "toolCall")
    .flatMap((part) => spawnedBy(part.name, part.arguments));
}

/** The turn starts or stops waiting on a yield: the chat says so, with what it waits on. */
export function waitOn(turn: Turn, waiting: boolean, spawned = turn.spawned): void {
  if (waiting === turn.yielded) return;
  turn.yielded = waiting;
  turn.emit({ requestId: turn.requestId, type: "waiting", subagents: waiting ? spawned : null });
}

const continuesRestart = S.is(
  S.Struct({
    __openclaw: S.Struct({ continuation: S.Struct({ source: S.Literal("restart") }) }),
  }),
);

/**
 * Rows grouped by run into what each turn showed: a run that starts after one
 * that yielded is its continuation, one after a message sent mid-turn (a
 * steer) that message's run; any other is a turn of its own. A message sent
 * after a yield starts a turn of its own, as it does in the chat, and so does
 * one another session sent.
 */
export function runChains(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const chains: Record<string, unknown>[][] = [];
  let run: unknown;
  let steered = false;
  let last: Record<string, unknown>[] | undefined;
  for (const row of rows) {
    if (isSpoken(row)) continue;
    // A delivery is a turn of its own that leaves the runs around it as they were.
    if (isDelivery(row)) {
      chains.push([row]);
      continue;
    }
    const id = runOf(row) ?? run;
    const sentAfterYield = row.role === "user" && last !== undefined && waitingOnYield(last);
    const restart = id !== run && row.role === "assistant" && continuesRestart(row);
    const requested = isRequest(row);
    if (
      !last ||
      requested ||
      sentAfterYield ||
      (id !== run && !restart && !steered && !waitingOnYield(last))
    ) {
      last = [row];
      chains.push(last);
    } else last.push(row);
    if (row.role === "user" && !requested) steered = true;
    else if (id !== run) steered = false;
    run = id;
  }
  return chains;
}

/** A turn's rows: from its message (or a run the agent started, its first row), its chain. */
export function turnRows(
  rows: Record<string, unknown>[],
  requestId: string,
  runId: string,
): Record<string, unknown>[] | null {
  const start = requestId.startsWith(AGENT_RUN)
    ? rows.findIndex((m) => runOf(m) === runId)
    : rows.findLastIndex((m) => m.role === "user" && sendKeyOf(m) === requestId) + 1;
  if (requestId.startsWith(AGENT_RUN) ? start < 0 : start === 0) return null;
  const chains = runChains(rows.slice(start));
  if (requestId.startsWith(AGENT_RUN)) return chains[0] ?? [];
  return chains.find(([first]) => !isRequest(first)) ?? [];
}

/** The gateway's note that a run of the turn failed before its reply: under its own run, or the one a restart gave up on. */
function failureIn(rows: Record<string, unknown>[], runs: Set<unknown>): string | undefined {
  const note = rows.findLast((m) => {
    if (m.customType !== "run-failed-before-reply" || m.display !== true) return false;
    const run = runOf(m);
    return runs.has(typeof run === "string" ? run.replace(/^restart-resume:/, "") : run);
  });
  return (note && textOf(note).trim()) || undefined;
}

/** How a turn that's over ended: answered, or as the gateway says it failed. */
export const endingOf = (requestId: string, state?: RunState): ChatEvent =>
  state?.failure && !state.answered
    ? { requestId, type: "error", message: `agent_error: ${state.failure}` }
    : { requestId, type: "done", responseId: null };

const OLDER_PAGE = { limit: 1000, maxBytes: 3 * 1024 * 1024 };
const MAX_OLDER_PAGES = 4;

/**
 * The session's latest rows, back to the turn's start. The gateway's page is cut at 512 KB, which
 * some 25 tool calls fill: the message that started them is then on an older one.
 */
const readTurnHistory = Effect.fnUntraced(function* ({
  gateway,
  sessionKey,
  requestId,
  runId,
}: Turn) {
  const page = (params: object) =>
    gateway.client.request("chat.history", { sessionKey, ...params }).pipe(readChatHistory);
  const { messages, sessionInfo, olderCursor } = yield* page({ limit: 200 });
  const all = [...(messages ?? [])];
  let cursor = olderCursor;
  for (let read = 0; cursor && read < MAX_OLDER_PAGES; read++) {
    if (turnRows(all, requestId, runId)) break;
    const older = yield* page({ ...OLDER_PAGE, cursor });
    if (older.windowReset)
      return yield* Effect.fail(
        new OperationFailed({
          message: "The session changed while it was read.",
          reason: "session_changed",
        }),
      );
    all.unshift(...(older.messages ?? []));
    cursor = older.olderCursor;
  }
  return { all, info: sessionInfo ?? {} };
});

export const runState = Effect.fnUntraced(function* (
  turn: Turn,
): Effect.fn.Return<RunState, GatewayFailure> {
  const { all, info } = yield* readTurnHistory(turn);
  const rows = turnRows(all, turn.requestId, turn.runId);
  // A continuation joins the chain: anything after it (a message sent since) ends the wait.
  const last = rows?.at(-1);
  const waiting =
    rows && last ? waitingOnYield(rows) && all.findLast((m) => !isDelivery(m)) === last : false;
  const chain = new Set((rows ?? []).map(runOf));
  const failure = failureIn(all, new Set([...chain, turn.runId, turn.requestId, ...turn.steers]));
  const ids = info.activeRunIds ?? (info.hasActiveRun ? [turn.runId] : []);
  return {
    found: rows !== null,
    messages: rows ? transcript(rows, turn.sessionKey) : [],
    // While it waits on a yield, the run that starts is its continuation.
    active: ids.filter((id) => ownsRun(turn, id) || chain.has(id) || waiting),
    waiting,
    spawned: rows ? spawnedIn(rows) : [],
    answered: rows ? answeredHere(rows, turn.sessionKey) : false,
    ...(failure && { failure }),
  };
});

const readSession = read(
  S.Struct({
    session: S.optional(rowSchema).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);

export const sessionName = Effect.fnUntraced(function* (
  turn: Turn,
  key: string,
): Effect.fn.Return<string> {
  const { session } = yield* turn.gateway.client
    .request("sessions.describe", { key })
    .pipe(readSession)
    .pipe(Effect.catch(() => Effect.succeed({ session: undefined })));
  const name = session?.label ?? session?.displayName ?? session?.derivedTitle;
  return typeof name === "string" && name ? name : "a subagent";
});

const readParent = read(
  S.Struct({
    session: S.optional(
      S.Struct({
        parentSessionKey: S.optional(S.Unknown),
        spawnedBy: S.optional(S.Unknown),
      }),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  }),
);

export const descends = Effect.fnUntraced(function* (turn: Turn, key: string) {
  const cached = turn.descendants.get(key);
  if (cached) return yield* cached;
  const known = yield* Effect.cached(
    Effect.gen(function* () {
      let current = key;
      for (let depth = 0; depth < 8; depth++) {
        const { session } = yield* turn.gateway.client
          .request("sessions.describe", { key: current })
          .pipe(readParent);
        const parent = session?.parentSessionKey ?? session?.spawnedBy;
        if (typeof parent !== "string" || !parent) return false;
        if (parent === turn.sessionKey) return true;
        current = parent;
      }
      return false;
    }).pipe(Effect.catch(() => Effect.succeed(false))),
  );
  turn.descendants.set(key, known);
  return yield* known;
});

export function catchUp(turn: Turn, state: RunState): void {
  turn.resynced = true;
  if (state.found)
    turn.emit({ requestId: turn.requestId, type: "transcript", messages: state.messages });
  turn.text.replay();
}
