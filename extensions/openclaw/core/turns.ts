import * as Deferred from "effect/Deferred";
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
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { OpenClawText } from "./openclaw-stream.ts";
import {
  type Gateway,
  connectError,
  isNotConfigured,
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
  AGENT_RUN,
  newTurn,
} from "./run-state.ts";
import { remember } from "./deliveries.ts";
import { nameSession } from "./titles.ts";
import { type Session, type Methods, reconnectDelay } from "./session.ts";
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

const unknownRun = (requestId: string): ChatEvent =>
  requestId.startsWith(AGENT_RUN)
    ? { requestId, type: "done", responseId: null }
    : { requestId, type: "error", message: "not_received" };

export function turnMethods(
  { connection, activity, turns, listeners, closeListeners }: Session,
  calls: ReturnType<typeof createTalks>,
  tools: ReturnType<typeof createToolHost>,
  { sent, announced, going, continuing }: ReturnType<typeof createWatcher>,
): Methods<"sendTurn" | "resume" | "cancel" | "steer" | "respondApproval" | "answerQuestion"> {
  const { gateway } = connection;

  const asks = createAsks(turns);

  const waitToReconnect = (attempt: number): Promise<boolean> =>
    activity.wait(reconnectDelay(attempt));

  async function follow(
    turn: Turn,
    settings: OpenClawSettings,
    start: (going: () => boolean) => Promise<void>,
  ): Promise<void> {
    const { requestId, sessionKey, emit } = turn;
    const finished = Deferred.makeUnsafe<void>();
    const active = () => !Deferred.isDoneUnsafe(finished);
    turn.finish = (event) => {
      if (!Deferred.doneUnsafe(finished, Effect.void)) return;
      turn.toolCalls.abort();
      emit(event);
    };
    turns.set(requestId, turn);

    const steps = createSteps(turn);
    let quiet: Fiber.Fiber<void> | undefined;
    let reconnecting = false;
    let started = false;
    let lastLostClient: Gateway["client"] | null = null;

    async function emitTranscript(known?: RunState): Promise<void> {
      try {
        const state = known ?? (await runState(turn));
        if (active() && state.found)
          emit({ requestId, type: "transcript", messages: state.messages });
      } catch (error) {
        logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
      }
    }

    async function settle(state?: RunState): Promise<void> {
      turn.ending = true;
      if (turn.resynced || steps.needTranscript()) await emitTranscript(state);
      turn.finish({ requestId, type: "done", responseId: null });
    }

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
      quiet = activity.after(QUIET_MS, () => void check());
    }

    function followRunsIn(state: RunState): boolean {
      waitOn(turn, state.waiting, state.spawned);
      for (const id of state.active) adopt(id);
      return state.active.length > 0 || turn.yielded;
    }

    async function check(): Promise<void> {
      try {
        const state = await runState(turn);
        if (!active()) return;
        if (followRunsIn(state)) return checkOnceQuiet();
        turn.resynced = true;
        await settle(state);
      } catch {
        checkOnceQuiet();
      }
    }

    function runEnded(yielded: boolean): void {
      quiet?.interruptUnsafe();
      if (yielded) {
        waitOn(turn, true);
        checkOnceQuiet();
      } else if ([turn.runId, ...turn.steers].every((id) => turn.finals.has(id))) void settle();
      else void check();
    }

    async function pickUp(): Promise<"done" | "connection lost"> {
      turn.gateway = await gateway(settings);
      turn.text = new OpenClawText(requestId, emit);
      const state = await runState(turn);
      if (!active()) return "done";
      logger.info("agent", "openclaw run picked up again", {
        requestId,
        active: state.active.length,
        waiting: state.waiting,
      });
      turn.resynced = true;
      if (!followRunsIn(state)) {
        await settle(state);
        return "done";
      }
      catchUp(turn, state);
      await asks.watchSession(turn);
      if (lastLostClient === turn.gateway.client) return "connection lost";
      checkOnceQuiet();
      return "done";
    }

    async function pickUpOnceBack(): Promise<void> {
      for (let attempt = 0; await waitToReconnect(attempt); attempt++) {
        if (!active()) return;
        try {
          if ((await pickUp()) === "done") return;
        } catch (error) {
          if (isNotConfigured(error))
            return turn.finish({ requestId, type: "error", message: "detached" });
          logger.info("agent", "openclaw reconnect failed", { requestId, error: String(error) });
        }
      }
    }

    async function reconnect(): Promise<void> {
      if (reconnecting) return;
      reconnecting = true;
      quiet?.interruptUnsafe();
      try {
        await pickUpOnceBack();
      } finally {
        reconnecting = false;
      }
    }

    const onEvent = createTurnListener(turn, steps, asks.eventHandlers, {
      showedActivity: checkOnceQuiet,
      started: adopt,
      ended: runEnded,
    });
    const onClose = (client: Gateway["client"]) => {
      lastLostClient = client;
      if (started && client === turn.gateway.client) void reconnect();
    };
    listeners.add(onEvent);
    closeListeners.add(onClose);
    try {
      checkOnceQuiet();
      await start(active);
      started = true;
      if (lastLostClient === turn.gateway.client) void reconnect();
      await Effect.runPromise(Deferred.await(finished));
    } catch (error) {
      logger.info("agent", "openclaw turn failed", { requestId, error: String(error) });
      turn.finish({
        requestId,
        type: "error",
        message: `agent_error: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      quiet?.interruptUnsafe();
      listeners.delete(onEvent);
      closeListeners.delete(onClose);
      if (turns.get(requestId) === turn) turns.delete(requestId);
      asks.withdraw(turn);
      void turn.gateway.client
        .request("sessions.messages.unsubscribe", { key: sessionKey })
        .catch(() => {});
    }
  }

  async function sendUntilReceived(
    turn: Turn,
    message: Parameters<typeof sendAsOwner>[1],
    settings: OpenClawSettings,
    going: () => boolean,
  ): Promise<{ runId?: string } | "gave up"> {
    const { requestId } = turn;
    try {
      return await sendAsOwner(turn.gateway, message, tools.device);
    } catch (error) {
      if (error instanceof GatewayProtocolRequestError) throw error;
      logger.info("agent", "openclaw send lost its connection", { requestId });
    }
    for (let attempt = 0; await waitToReconnect(attempt); attempt++) {
      if (!going()) return "gave up";
      try {
        turn.gateway = await gateway(settings);
        const { found: alreadyReceived } = await runState(turn);
        if (!going()) return "gave up";
        return alreadyReceived ? {} : await sendAsOwner(turn.gateway, message, tools.device);
      } catch (error) {
        if (error instanceof GatewayProtocolRequestError || isNotConfigured(error)) throw error;
        logger.info("agent", "openclaw send retry failed", { requestId, error: String(error) });
      }
    }
    return "gave up";
  }

  async function showFollowed(turn: Turn, emit: Emit): Promise<void> {
    try {
      catchUp(turn, await runState(turn));
    } catch (error) {
      logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
    }
    asks.repeat(turn.requestId, emit);
  }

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

  function abortRun(
    turn: Turn,
    client: Gateway["client"],
    waitingOnYield: boolean,
  ): Promise<unknown> {
    const isOnlyRun = turn.steers.size === 0 && !waitingOnYield;
    return client.request("chat.abort", {
      sessionKey: turn.sessionKey,
      ...(isOnlyRun ? { runId: turn.runId } : {}),
    });
  }

  async function abortOnceBack(
    turn: Turn,
    waitingOnYield: boolean,
    url: string,
    version: number,
  ): Promise<void> {
    const isSameConnection = () => version === connection.version;
    for (let attempt = 0; attempt < MAX_ABORT_ATTEMPTS; attempt++) {
      if (!(await waitToReconnect(attempt)) || !isSameConnection()) return;
      try {
        const g = await gateway({ ...OPENCLAW_DEFAULTS, url });
        if (isSameConnection()) await abortRun(turn, g.client, waitingOnYield);
        return;
      } catch (error) {
        if (error instanceof GatewayProtocolRequestError || isNotConfigured(error)) return;
      }
    }
  }

  return {
    async sendTurn(input, settings, emit) {
      const { requestId } = input;
      let g: Gateway;
      try {
        g = await gateway(settings);
      } catch (error) {
        return emit({ requestId, type: "error", message: connectError(error) });
      }

      let sessionKey = input.sessionId;
      if (!sessionKey) {
        sessionKey = `agent:${await startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
        emit({ requestId, type: "session", sessionId: sessionKey });
        void nameSession(g, sessionKey, input.input, (title) =>
          emit({ requestId, type: "title", title }),
        );
      }

      const attachments = await Promise.all(
        (input.attachments ?? []).map(async (a) => ({
          type: a.kind,
          mimeType: a.mime,
          fileName: a.name,
          content: toBase64(await readAttachment(a)),
        })),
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
      await follow(turn, settings, async (going) => {
        const accepted = await sendUntilReceived(turn, message, settings, going);
        if (accepted === "gave up") return;
        turn.runId = accepted.runId ?? requestId;
        await asks.watchSession(turn);
      });
    },

    async resume({ requestId, sessionId }, settings, emit) {
      const following = turns.get(requestId);
      if (following) return showFollowed(following, emit);
      let turn: Turn;
      let state: RunState;
      try {
        turn = newTurn(requestId, sessionId, await gateway(settings), emit);
        state = await runState(turn);
      } catch (error) {
        logger.info("agent", "openclaw resume failed", { requestId, error: String(error) });
        return emit({ requestId, type: "error", message: "detached" });
      }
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
      if (!state.found && !state.active.includes(turn.runId)) return emit(unknownRun(requestId));
      takeOver(turn, state);
      if (state.active.length === 0 && !state.waiting)
        return emit({ requestId, type: "done", responseId: null });
      await follow(turn, settings, () => asks.watchSession(turn));
    },

    cancel(requestId) {
      const turn = turns.get(requestId);
      if (!turn) return;
      turn.toolCalls.abort();
      const waitingOnYield = turn.yielded;
      if (waitingOnYield) continuing.delete(turn.sessionKey);
      const stopped = () => turn.finish({ requestId, type: "error", message: "cancelled" });
      const { url, client } = turn.gateway;
      const { version } = connection;
      void abortRun(turn, client, waitingOnYield).then(
        () => waitingOnYield && stopped(),
        async (error: unknown) => {
          stopped();
          if (!(error instanceof GatewayProtocolRequestError))
            await abortOnceBack(turn, waitingOnYield, url, version);
        },
      );
    },

    async steer(requestId, input) {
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
      try {
        const sent = await sendAsOwner(
          turn.gateway,
          { sessionKey: turn.sessionKey, message: input, idempotencyKey: key, queueMode: "steer" },
          tools.device,
        );
        if (sent.runId) turn.steers.add(sent.runId);
        return true;
      } catch {
        turn.steers.delete(key);
        return false;
      }
    },

    ...asks.methods,
  };
}
