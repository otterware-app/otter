import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { getOtterUser, onOtterAccountChange } from "@otter/runtime/identity/otter-account";
import { supervised, subscribe } from "@otter/runtime/background";
import { attempt, evaluate } from "@otter/runtime/effects";
import { measure } from "@otter/shared/error-reports";
import { broadcast } from "@otter/runtime/events";
import { logger, UserError } from "@otter/runtime/logger";
import { answerToolApproval } from "./tools/index.ts";
import {
  type AgentId,
  type ApprovalDecision,
  type ChatEvent,
  type Emit,
  type ResumeTurnInput,
  type SendTurnInput,
} from "@otter/contracts/agent-provider";
import { agentOf } from "./providers.ts";

function emit(event: ChatEvent): void {
  broadcast("agent:chatEvent", event);
}

/** How a turn ends that's the user's doing, or theirs to fix in Settings: not a failure of ours. */
const USERS_TO_SETTLE = new Set([
  "cancelled",
  "refused",
  "provider_disabled",
  "not_configured",
  "not_installed",
  "unauthorized",
  "pairing_required",
  "origin_not_allowed",
]);

const OFFLINE = new Set(["unreachable", "detached"]);

const KNOWN_TURN_CODES = new Set([
  ...USERS_TO_SETTLE,
  ...OFFLINE,
  "timeout",
  "session_not_found",
  "not_received",
  "agent_error",
]);

function turnErrorCode(error: string): string {
  const raw = /^[a-z][a-z0-9_]*(?=$|: )/.exec(error)?.[0];
  if (!raw) return "agent_error";
  if (KNOWN_TURN_CODES.has(raw) || /^http_[1-5]\d\d$/.test(raw)) return raw;
  return "agent_error";
}

/** Reports a turn's error by its allowlisted code alone: text after it (`agent_error: …`) can name the user's files. */
function reportTurnError(kind: string, error: string): void {
  const code = turnErrorCode(error);
  if (USERS_TO_SETTLE.has(code)) return logger.info("agent", "turn ended", { kind, code });
  const message = OFFLINE.has(code)
    ? "Couldn't connect to an agent for a turn"
    : code === "timeout"
      ? "An agent's turn timed out"
      : "An agent's turn failed";
  logger.failure("agent", message, new Error(code), { agent: kind, phase: "turn" });
}

function turnCrash(error: unknown): Error {
  const copy = new Error("turn_crashed");
  if (error instanceof Error && error.stack) {
    const header = error.message ? `${error.name}: ${error.message}` : error.name;
    const rest = error.stack.startsWith(header) ? error.stack.slice(header.length) : null;
    copy.stack =
      rest !== null && (rest === "" || rest.startsWith("\n"))
        ? `Error: turn_crashed${rest}`
        : "Error: turn_crashed";
  }
  return copy;
}

class TurnRefused extends Data.TaggedError("TurnRefused")<{ error: UserError }> {}

const submit = Effect.fnUntraced(function* (
  run: (emit: Emit) => Promise<void>,
  emit: Emit,
): Effect.fn.Return<void, Error | TurnRefused> {
  yield* attempt(() => run(emit)).pipe(
    Effect.mapError((error) => (error instanceof UserError ? new TurnRefused({ error }) : error)),
  );
});

export const makeTurns = Effect.gen(function* () {
  const fibers = yield* FiberSet.make();
  const launch = yield* FiberSet.runtime(fibers)();
  let user = getOtterUser()?.id;
  yield* subscribe(() =>
    onOtterAccountChange(() => {
      const next = getOtterUser()?.id;
      if (next === user) return;
      user = next;
      for (const fiber of fibers) fiber.interruptUnsafe();
    }),
  );

  // A resumed turn may already be followed. In that case the provider returns without an event.
  function runTurn(
    kind: string,
    requestId: string,
    run: (emit: Emit) => Promise<void>,
    crashed: string,
    endsWhenSettled = false,
  ): void {
    const account = getOtterUser()?.id;
    const follow = (signal: AbortSignal) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        const onEvent: Emit = (event) => {
          if (getOtterUser()?.id !== account || signal.aborted) return;
          emit(event);
          if (Deferred.isDoneUnsafe(done) || event.requestId !== requestId) return;
          if (event.type === "error") reportTurnError(kind, event.message);
          if (event.type === "done" || event.type === "error")
            Deferred.doneUnsafe(done, Effect.void);
        };
        const current = () =>
          !signal.aborted && getOtterUser()?.id === account && !Deferred.isDoneUnsafe(done);
        const send = submit(run, onEvent).pipe(
          Effect.andThen(endsWhenSettled ? Effect.void : Effect.never),
          Effect.catchTag("TurnRefused", ({ error }) =>
            Effect.sync(() => {
              if (!current()) return;
              if (error.reported !== undefined)
                logger.failure("agent", "An agent's turn failed", error, {
                  agent: kind,
                  phase: "turn",
                });
              else reportTurnError(kind, "refused");
              emit({ requestId, type: "error", message: `refused: ${error.message}` });
            }),
          ),
          Effect.catch((error) =>
            Effect.sync(() => {
              if (!current()) return;
              logger.failure("agent", "An agent's turn crashed", turnCrash(error), {
                agent: kind,
                phase: "turn",
              });
              emit({ requestId, type: "error", message: crashed });
            }),
          ),
        );
        yield* Effect.raceFirst(send, Deferred.await(done));
        Deferred.doneUnsafe(done, Effect.void);
      });
    launch(
      supervised(
        "Agents.turn",
        attempt((signal) =>
          measure(
            `${kind} turn`,
            "agent.turn",
            () => Effect.runPromise(follow(signal), { signal }),
            { agent: kind },
          ),
        ),
      ),
    );
  }

  const sendTurn = Effect.fnUntraced(function* (
    id: AgentId,
    turn: SendTurnInput,
  ): Effect.fn.Return<void, Error> {
    const { provider, settings, entry } = yield* agentOf(id);
    logger.info("agent", "send", {
      kind: entry.kind,
      id,
      requestId: turn.requestId,
      chars: turn.input.length,
      session: turn.sessionId ? "existing" : "new",
      skill: turn.skill?.name,
    });
    if (!settings.enabled) {
      emit({
        requestId: turn.requestId,
        type: "error",
        message: "provider_disabled",
      });
      return;
    }
    runTurn(
      entry.kind,
      turn.requestId,
      (send) => provider.sendTurn(turn, settings, send),
      "unreachable",
    );
  });

  const resumeTurn = Effect.fnUntraced(function* (
    id: AgentId,
    turn: ResumeTurnInput,
  ): Effect.fn.Return<boolean, Error> {
    const { provider, settings, entry } = yield* agentOf(id);
    const resume = provider.resume?.bind(provider);
    if (!resume || !settings.enabled) return false;
    logger.info("agent", "resume", { id, requestId: turn.requestId });
    runTurn(entry.kind, turn.requestId, (send) => resume(turn, settings, send), "detached", true);
    return true;
  });

  return { sendTurn, resumeTurn };
});

export const answerQuestion = Effect.fnUntraced(function* (
  id: AgentId,
  requestId: string,
  questionId: string,
  answers: Record<string, string[]> | null,
): Effect.fn.Return<void, Error> {
  logger.info("agent", "question", { id, requestId, skipped: answers === null });
  const { provider } = yield* agentOf(id);
  if (provider.answerQuestion)
    yield* attempt(() => provider.answerQuestion!(requestId, questionId, answers));
});

export const respondApproval = Effect.fnUntraced(function* (
  id: AgentId,
  requestId: string,
  approvalId: string,
  decision: ApprovalDecision,
): Effect.fn.Return<void, Error> {
  logger.info("agent", "approval", { id, requestId, decision });
  if (answerToolApproval(approvalId, decision, requestId)) return;
  const { provider } = yield* agentOf(id);
  yield* attempt(() => provider.respondApproval(requestId, approvalId, decision));
});

export const steerTurn = Effect.fnUntraced(function* (
  id: AgentId,
  requestId: string,
  input: string,
): Effect.fn.Return<boolean, Error> {
  const { provider } = yield* agentOf(id);
  const accepted = yield* attempt(() => provider.steer(requestId, input));
  logger.info("agent", "steer", { id, requestId, accepted });
  return accepted;
});

export const cancelTurn = Effect.fnUntraced(function* (
  id: AgentId,
  requestId: string,
): Effect.fn.Return<void, Error> {
  const { provider } = yield* agentOf(id);
  yield* evaluate(() => provider.cancel(requestId));
});
