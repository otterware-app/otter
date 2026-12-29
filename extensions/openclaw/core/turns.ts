import * as Deferred from "effect/Deferred";
import { ProviderOffline } from "@otter/contracts/failures";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import {
  logger,
  readAttachment,
  toBase64,
  type ChatEvent,
  type Emit,
} from "@otter/core/extension-kit";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";

import { matchAccess } from "./access.ts";
import { OpenClawText } from "./openclaw-stream.ts";
import {
  type Gateway,
  connectError,
  type ConnectionFailure,
  startingAgent,
  sendAsOwner,
} from "./gateway.ts";
import {
  type Turn,
  ownsRun,
  type RunState,
  runState,
  waitOn,
  catchUp,
  endingOf,
  AGENT_RUN,
  newTurn,
} from "./run-state.ts";
import { remember } from "./deliveries.ts";
import { nameSession } from "./titles.ts";
import { type Session, type Methods, reconnectSchedule, RECONNECT_DELAYS_MS } from "./session.ts";
import type { createToolHost } from "./tools.ts";
import type { createTalks } from "./openclaw-talk.ts";
import { createAsks } from "./turn-asks.ts";
import { createTurnListener } from "./turn-events.ts";
import { createSteps } from "./turn-steps.ts";
import type { createWatcher } from "./watch.ts";
/** The gateway closes every chat on the connection when a frame is over 25 MB. */
const MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
const QUIET_MS = 60_000;
const MAX_ABORT_ATTEMPTS = 120;

const REPLY_NOT_FOUND =
  "agent_error: The run ended, but its reply isn't in OpenClaw's history any more.";

/** A run of the agent's own that isn't in the history had nothing to say. */
const missingRun = (requestId: string, message: string): ChatEvent =>
  requestId.startsWith(AGENT_RUN)
    ? { requestId, type: "done", responseId: null }
    : { requestId, type: "error", message };

export function turnMethods(
  { connection, activity, turns, listeners, closeListeners }: Session,
  calls: ReturnType<typeof createTalks>,
  tools: ReturnType<typeof createToolHost>,
  { sent, announced, going, continuing }: ReturnType<typeof createWatcher>,
): Methods<"sendTurn" | "resume" | "cancel" | "steer" | "respondApproval" | "answerQuestion"> {
  const { gateway } = connection;

  const asks = createAsks(turns, activity);

  const transient = (error: ConnectionFailure) =>
    error._tag === "ProviderOffline" || error._tag === "ProviderTimedOut";

  const follow = Effect.fnUntraced(function* (
    turn: Turn,
    settings: OpenClawSettings,
    start: (going: () => boolean) => Effect.Effect<void, Error>,
  ): Effect.fn.Return<void> {
    const { requestId, sessionKey, emit } = turn;
    const finished = Deferred.makeUnsafe<void>();
    const active = () => !Deferred.isDoneUnsafe(finished);
    turn.finish = (event) => {
      if (!Deferred.doneUnsafe(finished, Effect.void)) return;
      Deferred.doneUnsafe(turn.toolCalls, Effect.void);
      emit(event);
    };
    turns.set(requestId, turn);

    const steps = createSteps(turn);
    let quiet: Fiber.Fiber<void> | undefined;
    let reconnecting = false;
    let started = false;
    let lastLostClient: Gateway["client"] | null = null;

    const readBack = Effect.fnUntraced(function* (known?: RunState) {
      const state =
        known ?? (yield* runState(turn).pipe(Effect.catch(() => Effect.succeed(undefined))));
      if (active() && state?.found)
        emit({ requestId, type: "transcript", messages: state.messages });
      return state;
    });

    const settle = Effect.fnUntraced(function* (state?: RunState): Effect.fn.Return<void> {
      turn.ending = true;
      if (state && !state.found && turn.finals.size === 0)
        return turn.finish(missingRun(requestId, REPLY_NOT_FOUND));
      const read = turn.resynced || steps.needTranscript() ? yield* readBack(state) : state;
      turn.finish(endingOf(requestId, read));
    });

    function adopt(runId: string): void {
      if (ownsRun(turn, runId) || sent.has(runId)) return;
      logger.info("agent", "openclaw run continues the turn", { requestId, runId });
      for (const id of [turn.runId, ...turn.steers]) turn.finals.add(id);
      turn.steers.add(runId);
      remember(announced, runId);
      waitOn(turn, false);
      turn.spawned = [];
      turn.text.nextRun();
    }

    function checkOnceQuiet(): void {
      quiet?.interruptUnsafe();
      if (active()) quiet = activity.run(check().pipe(Effect.delay(QUIET_MS)));
    }

    function followRunsIn(state: RunState): boolean {
      waitOn(turn, state.waiting, state.spawned);
      for (const id of state.active) adopt(id);
      return state.active.length > 0 || turn.yielded;
    }

    const check = Effect.fnUntraced(function* (): Effect.fn.Return<void> {
      const state = yield* runState(turn).pipe(Effect.catch(() => Effect.succeed(null)));
      if (!active()) return;
      if (!state || followRunsIn(state)) return checkOnceQuiet();
      turn.resynced = true;
      yield* settle(state);
    });

    function runEnded(yielded: boolean): void {
      quiet?.interruptUnsafe();
      if (yielded) {
        waitOn(turn, true);
        checkOnceQuiet();
      } else if ([turn.runId, ...turn.steers].every((id) => turn.finals.has(id)))
        activity.run(settle());
      else activity.run(check());
    }

    function runFailed(message: string): void {
      const failed = { requestId, type: "error" as const, message };
      // One picked up again can have used the tool before it was.
      if (!steps.usesMessage() && !turn.resynced) return turn.finish(failed);
      turn.ending = true;
      activity.run(
        Effect.map(readBack(), (state) =>
          turn.finish(state?.answered ? { requestId, type: "done", responseId: null } : failed),
        ),
      );
    }

    const pickUp = Effect.fnUntraced(function* (): Effect.fn.Return<void, ConnectionFailure> {
      if (!active()) return;
      turn.gateway = yield* gateway(settings);
      if (!active()) return;
      turn.text = new OpenClawText(requestId, emit);
      const state = yield* runState(turn);
      if (!active()) return;
      logger.info("agent", "openclaw run picked up again", {
        requestId,
        active: state.active.length,
        waiting: state.waiting,
      });
      turn.resynced = true;
      if (!followRunsIn(state)) {
        yield* settle(state);
        return;
      }
      catchUp(turn, state);
      yield* asks.watchSession(turn);
      if (lastLostClient === turn.gateway.client)
        return yield* Effect.fail(new ProviderOffline({ message: "connection lost" }));
      checkOnceQuiet();
      return;
    });

    function reconnect() {
      if (reconnecting || !active()) return;
      reconnecting = true;
      quiet?.interruptUnsafe();
      activity.run(
        pickUp().pipe(
          Effect.catchTag("NotConfigured", () =>
            Effect.sync(() => turn.finish({ requestId, type: "error", message: "detached" })),
          ),
          Effect.retry({ schedule: reconnectSchedule(1), while: active }),
          Effect.delay(RECONNECT_DELAYS_MS[0]),
          Effect.raceFirst(Deferred.await(finished)),
          Effect.ensuring(
            Effect.sync(() => {
              reconnecting = false;
            }),
          ),
          Effect.ignore,
        ),
      );
    }

    const onEvent = createTurnListener(turn, steps, asks.eventHandlers, {
      showedActivity: checkOnceQuiet,
      started: adopt,
      ended: runEnded,
      failed: runFailed,
    });
    const onClose = (client: Gateway["client"]) => {
      lastLostClient = client;
      if (started && client === turn.gateway.client) reconnect();
    };
    listeners.add(onEvent);
    closeListeners.add(onClose);
    try {
      checkOnceQuiet();
      const result = yield* Effect.result(
        start(active).pipe(Effect.raceFirst(Deferred.await(finished))),
      );
      if (result._tag === "Failure") {
        logger.info("agent", "openclaw turn failed", { requestId });
        turn.finish({
          requestId,
          type: "error",
          message: `agent_error: ${result.failure.message}`,
        });
        return;
      }
      started = true;
      if (lastLostClient === turn.gateway.client) reconnect();
      yield* Deferred.await(finished);
      // Let the rest of the current batch of gateway frames reach the turn before unsubscribing.
      yield* Effect.callback<void>((resume) => queueMicrotask(() => resume(Effect.void)));
    } finally {
      quiet?.interruptUnsafe();
      listeners.delete(onEvent);
      closeListeners.delete(onClose);
      if (turns.get(requestId) === turn) turns.delete(requestId);
      asks.withdraw(turn);
      activity.run(
        turn.gateway.client
          .request("sessions.messages.unsubscribe", { key: sessionKey })
          .pipe(Effect.ignore),
      );
    }
  });

  const sendUntilReceived = Effect.fnUntraced(function* (
    turn: Turn,
    message: Parameters<typeof sendAsOwner>[1],
    settings: OpenClawSettings,
    going: () => boolean,
  ): Effect.fn.Return<{ runId?: string } | "gave up", ConnectionFailure> {
    let retrying = false;
    const send = Effect.gen(function* (): Effect.fn.Return<
      { runId?: string } | "gave up",
      ConnectionFailure
    > {
      if (!going()) return "gave up";
      if (retrying) {
        turn.gateway = yield* gateway(settings);
        const state = yield* runState(turn);
        if (!going()) return "gave up";
        if (state.found) return {};
      }
      retrying = true;
      yield* matchAccess(turn.gateway, turn.sessionKey, settings.runtimeMode);
      if (!going()) return "gave up";
      return yield* sendAsOwner(turn.gateway, message, tools.device);
    });
    return yield* send.pipe(Effect.retry({ schedule: reconnectSchedule(), while: transient }));
  });

  const showFollowed = Effect.fnUntraced(function* (turn: Turn, emit: Emit) {
    const state = yield* runState(turn).pipe(Effect.catch(() => Effect.succeed(null)));
    if (state) catchUp(turn, state);
    asks.repeat(turn.requestId, emit);
  });

  function takeOver(turn: Turn, state: RunState): void {
    catchUp(turn, state);
    waitOn(turn, state.waiting, state.spawned);
    for (const id of state.active) {
      if (id === turn.runId) continue;
      turn.steers.add(id);
      remember(announced, id);
    }
    if (!state.active.includes(turn.runId)) turn.finals.add(turn.runId);
  }

  function abortRun(turn: Turn, client: Gateway["client"], waitingOnYield: boolean) {
    const isOnlyRun = turn.steers.size === 0 && !waitingOnYield;
    return client.request("chat.abort", {
      sessionKey: turn.sessionKey,
      ...(isOnlyRun ? { runId: turn.runId } : {}),
    });
  }

  const abortOnceBack = Effect.fnUntraced(function* (
    turn: Turn,
    waitingOnYield: boolean,
    url: string,
    version: number,
  ): Effect.fn.Return<void> {
    const abort = Effect.gen(function* () {
      if (version !== connection.version) return;
      const g = yield* gateway({ ...OPENCLAW_DEFAULTS, url });
      if (version === connection.version) yield* abortRun(turn, g.client, waitingOnYield);
    });
    yield* abort.pipe(
      Effect.retry({
        schedule: reconnectSchedule(1),
        times: MAX_ABORT_ATTEMPTS - 1,
        while: transient,
      }),
      Effect.delay(RECONNECT_DELAYS_MS[0]),
      Effect.ignore,
    );
  });

  return {
    sendTurn(input, settings, emit) {
      return Effect.gen(function* () {
        const { requestId } = input;
        const opened = yield* Effect.result(gateway(settings));
        if (opened._tag === "Failure")
          return emit({ requestId, type: "error", message: connectError(opened.failure) });
        const g = opened.success;
        let sessionKey = input.sessionId;
        if (!sessionKey) {
          sessionKey = `agent:${yield* startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
          emit({ requestId, type: "session", sessionId: sessionKey });
          activity.run(
            nameSession(g, sessionKey, input.input, (title) =>
              emit({ requestId, type: "title", title }),
            ),
          );
        }

        const attachments = yield* Effect.all(
          (input.attachments ?? []).map((a) =>
            readAttachment(a).pipe(
              Effect.map((bytes) => ({
                type: a.kind,
                mimeType: a.mime,
                fileName: a.name,
                content: toBase64(bytes),
              })),
            ),
          ),
          { concurrency: "unbounded" },
        );

        const turn = newTurn(requestId, sessionKey, g, emit);
        const message = {
          sessionKey,
          message: input.input,
          idempotencyKey: requestId,
          ...(attachments.length > 0 ? { attachments } : {}),
        };
        if (JSON.stringify(message).length > MAX_MESSAGE_BYTES)
          return emit({
            requestId,
            type: "error",
            message: "refused: Those files are too large for OpenClaw: about 18 MB per message.",
          });
        yield* follow(turn, settings, (going) =>
          Effect.gen(function* () {
            const accepted = yield* sendUntilReceived(turn, message, settings, going);
            if (accepted === "gave up") return;
            turn.runId = accepted.runId ?? requestId;
            yield* asks.watchSession(turn);
          }),
        );
      });
    },

    resume({ requestId, sessionId }, settings, emit) {
      return Effect.gen(function* () {
        const following = turns.get(requestId);
        if (following) return yield* showFollowed(following, emit);
        const resumed = yield* Effect.result(
          Effect.gen(function* () {
            const turn = newTurn(requestId, sessionId, yield* gateway(settings), emit);
            return { turn, state: yield* runState(turn) };
          }),
        );
        if (resumed._tag === "Failure")
          return emit({ requestId, type: "error", message: "detached" });
        const { turn, state } = resumed.success;
        logger.info("agent", "openclaw resume", {
          requestId,
          found: state.found,
          active: state.active.length,
          waiting: state.waiting,
        });
        if (
          requestId.startsWith(AGENT_RUN) &&
          going.has(turn.runId) &&
          !state.active.includes(turn.runId)
        )
          state.active.push(turn.runId);
        if (!state.found && !state.active.includes(turn.runId))
          return emit(missingRun(requestId, "not_received"));
        takeOver(turn, state);
        if (state.active.length === 0 && !state.waiting) return emit(endingOf(requestId, state));
        yield* follow(turn, settings, () => asks.watchSession(turn));
      });
    },

    cancel(requestId) {
      const turn = turns.get(requestId);
      if (!turn) return;
      Deferred.doneUnsafe(turn.toolCalls, Effect.void);
      const waitingOnYield = turn.yielded;
      if (waitingOnYield) continuing.delete(turn.sessionKey);
      const stopped = () => turn.finish({ requestId, type: "error", message: "cancelled" });
      const { url, client } = turn.gateway;
      const { version } = connection;
      activity.run(
        abortRun(turn, client, waitingOnYield).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (waitingOnYield) stopped();
            }),
          ),
          Effect.tapError(() => Effect.sync(stopped)),
          Effect.catchTag(["ProviderOffline", "ProviderTimedOut"], () =>
            abortOnceBack(turn, waitingOnYield, url, version),
          ),
          Effect.ignore,
          Effect.asVoid,
        ),
      );
    },

    steer(requestId, input) {
      return Effect.gen(function* () {
        const turn = turns.get(requestId);
        if (!turn) return false;
        // What a call asked of the agent takes nothing once the call is over: the message waits for it.
        if (calls.isCallWork(turn.runId)) return false;
        // A message sent after a hand-off starts a turn of its own; the
        // continuation, when it comes, is a run the agent started.
        if (turn.yielded) {
          continuing.delete(turn.sessionKey);
          turn.finish({ requestId, type: "done", responseId: null });
          return false;
        }
        // The gateway runs a send under its key: the turn owns it before its message
        // row can arrive, which would otherwise read as one sent from elsewhere.
        const key = crypto.randomUUID();
        turn.steers.add(key);
        const result = yield* Effect.result(
          sendAsOwner(
            turn.gateway,
            {
              sessionKey: turn.sessionKey,
              message: input,
              idempotencyKey: key,
              queueMode: "steer",
            },
            tools.device,
          ),
        );
        if (result._tag === "Failure") {
          turn.steers.delete(key);
          return false;
        }
        if (result.success.runId) turn.steers.add(result.success.runId);
        return true;
      });
    },

    ...asks.methods,
  };
}
