import { decodeRow, optionalBoolean, optionalNumber, optionalString, ownValue } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import * as Deferred from "effect/Deferred";
import { read, type Request } from "./gateway.ts";

import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import type * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import {
  type AgentActivity,
  logger,
  type TalkEvent,
  type TalkStart,
} from "@otter/core/extension-kit";

/** Adapted from OpenClaw (github.com/openclaw/openclaw, the Control UI's Gateway-relay Talk client; MIT, see THIRD_PARTY_NOTICES.md). */

/** The connection a call is on: the gateway ends its relay session when that connection goes. */
export type TalkGateway = { connection: object; request: Request; detaches: boolean };

type ToolResult = { result: unknown; willContinue?: boolean };

type Talk = {
  gateway: TalkGateway;
  sessionKey: string;
  emit: (event: TalkEvent) => void;
  heardAt: number;
  error?: string;
  /** The turn whose audio is playing: a `clear` for another turn is stale. */
  turnId: string | null;
  /** Marks sent to play and not yet played: the voice is still saying something. */
  marks: Set<string>;
  /** Answers for the voice, held until what it's saying has played, as OpenClaw's clients do. */
  held: Map<string, ToolResult>;
  /** Tool calls being answered, by call: `abort(true)` tells the voice it was cancelled. */
  calls: Map<string, (report: boolean) => void>;
  /** Tool calls the gateway settled itself, or cancelled: nothing more goes back for them. */
  settled: Set<string>;
};

const relayEventSchema = S.Struct({
  relaySessionId: optionalString,
  type: optionalString,
  audioBase64: optionalString,
  markName: optionalString,
  role: optionalString,
  text: optionalString,
  final: optionalBoolean,
  message: optionalString,
  reason: optionalString,
  callId: optionalString,
  name: optionalString,
  args: S.optional(S.Unknown),
  forced: optionalBoolean,
  talkEvent: S.optional(
    S.Struct({
      type: optionalString,
      final: optionalBoolean,
      turnId: optionalString,
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
type RelayEvent = typeof relayEventSchema.Type;

const agentFrameSchema = S.Struct({
  sessionKey: optionalString,
  runId: optionalString,
  stream: optionalString,
  data: S.optional(S.Struct({ phase: optionalString })).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
type AgentFrame = typeof agentFrameSchema.Type;

const chatFrameSchema = S.Struct({
  runId: optionalString,
  state: optionalString,
  errorMessage: optionalString,
  message: S.optional(
    S.Struct({
      content: S.optional(
        readableItems(
          S.Struct({
            type: optionalString,
            text: optionalString,
          }),
        ),
      ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
type ChatFrame = typeof chatFrameSchema.Type;

/** The voice hands the agent a request. */
const CONSULT = "openclaw_agent_consult";
/** The voice asks after, steers or cancels what the agent is doing. */
const CONTROL = "openclaw_agent_control";
const CONTROL_MODES = new Set(["status", "steer", "cancel", "followup"]);
/** OpenClaw's relay clients end a call whose audio goes unacknowledged this long. */
const AUDIO_ACK_MS = 30_000;
const CONSULT_TIMEOUT_MS = 120_000;
/** The window that started a call sends audio all the time, silence too: one that went quiet is gone. */
const SILENT_MS = 15_000;

const plain = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error: /, "");

const catalogSchema = S.Struct({
  realtime: S.optional(
    S.Struct({
      ready: optionalBoolean,
      providers: S.optional(
        readableItems(
          S.Struct({
            configured: optionalBoolean,
            transports: S.optional(S.mutable(S.Array(S.String))).pipe(
              S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
            ),
            brains: S.optional(S.mutable(S.Array(S.String))).pipe(
              S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
            ),
          }),
        ),
      ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});

const readCatalog = read(catalogSchema);

/** Whether the gateway has a realtime voice set up that streams through it and asks the agent. */
export function talkReady(g: TalkGateway) {
  // A gateway that just started is still finding its voices.
  return g.request("talk.catalog", {}).pipe(
    readCatalog,
    Effect.retry({
      schedule: Schedule.spaced(500),
      times: 10,
      while: (error) => "retryable" in error && error.retryable === true,
    }),
    Effect.map(({ realtime }) =>
      Boolean(
        realtime?.ready &&
        realtime.providers?.some(
          (p) =>
            p.configured &&
            p.transports?.includes("gateway-relay") &&
            p.brains?.includes("agent-consult"),
        ),
      ),
    ),
    Effect.catch(() =>
      Effect.sync(() => {
        logger.info("agent", "openclaw talk catalog failed");
        return false;
      }),
    ),
  );
}

const parseArgs = (args: unknown): Record<string, unknown> => {
  if (typeof args !== "string") return Option.getOrUndefined(decodeRow(args)) ?? {};
  try {
    return args.trim() ? (Option.getOrUndefined(decodeRow(JSON.parse(args))) ?? {}) : {};
  } catch {
    return { text: args.trim() };
  }
};

const readRelay = read(
  S.Struct({
    relaySessionId: optionalString,
    sessionId: optionalString,
    audio: S.optional(
      S.Struct({
        inputEncoding: S.String,
        outputEncoding: S.String,
        inputSampleRateHz: optionalNumber,
        outputSampleRateHz: optionalNumber,
      }),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  }),
);

const decodeAgentFrame = S.decodeUnknownSync(agentFrameSchema);

const decodeChatFrame = S.decodeUnknownSync(chatFrameSchema);

const decodeRelayEvent = S.decodeUnknownSync(relayEventSchema);

const readRun = read(S.Struct({ runId: S.String }));

const readCallStatus = read(
  S.Struct({
    status: optionalString,
    error: optionalString,
  }),
);

/** The calls with one agent: what its gateway relays goes to `onTalkFrame`. */
export function createTalks(activity: AgentActivity) {
  const talks = new Map<string, Talk>();
  /**
   * Runs the agent started in a session while a call was on it (what the voice asked of it), until
   * they end: the gateway takes nothing into them once the call is over, so they're never steered.
   */
  const callWork = new Set<string>();

  const isCallWork = (runId: string) => callWork.has(runId);
  const runs = new Map<string, (frame: ChatFrame) => void>();
  let watchdog: Fiber.Fiber<never> | undefined;

  const startTalk = Effect.fnUntraced(function* (
    g: TalkGateway,
    sessionKey: string,
    emit: (event: TalkEvent) => void,
  ): Effect.fn.Return<TalkStart, Error> {
    const created = yield* g
      .request("talk.session.create", {
        sessionKey,
        mode: "realtime",
        transport: "gateway-relay",
        brain: "agent-consult",
      })
      .pipe(
        readRelay,
        Effect.mapError(
          (error) => new Error(`OpenClaw can't talk: ${plain(error)}`, { cause: error }),
        ),
      );
    const talkId = created.relaySessionId ?? created.sessionId;
    if (!talkId) return yield* Effect.fail(new Error("Invalid gateway response."));
    const { audio } = created;
    if (audio?.inputEncoding !== "pcm16" || audio.outputEncoding !== "pcm16") {
      activity.run(g.request("talk.session.close", { sessionId: talkId }).pipe(Effect.ignore));
      return yield* Effect.fail(new Error("OpenClaw's voice sends audio Otter can't play."));
    }
    talks.set(talkId, {
      gateway: g,
      sessionKey,
      emit,
      heardAt: yield* Clock.currentTimeMillis,
      turnId: null,
      marks: new Set(),
      held: new Map(),
      calls: new Map(),
      settled: new Set(),
    });
    watchdog ??= activity.run(
      Effect.forever(
        Effect.map(Clock.currentTimeMillis, (now) => {
          for (const [id, talk] of talks)
            if (now - talk.heardAt > SILENT_MS) {
              logger.info("agent", "openclaw talk went quiet", { talkId: id });
              activity.run(endTalk(id));
            }
        }).pipe(Effect.delay(SILENT_MS / 3)),
      ),
    );
    logger.info("agent", "openclaw talk started", { talkId });
    return {
      talkId,
      sessionId: sessionKey,
      inputRate: audio.inputSampleRateHz ?? 24_000,
      outputRate: audio.outputSampleRateHz ?? 24_000,
    };
  });

  /**
   * A request in a call. One that fails ends the call, as in OpenClaw's clients; one the gateway
   * answers after it closed the session, with its reason already given, is nothing more.
   */
  const relay = Effect.fnUntraced(function* (
    talkId: string,
    talk: Talk,
    method: string,
    params: object,
    options?: { timeoutMs: number },
  ): Effect.fn.Return<void> {
    const result = yield* Effect.result(
      talk.gateway.request(method, { sessionId: talkId, ...params }, options),
    );
    if (result._tag === "Failure") {
      const error = result.failure;
      if (!talks.has(talkId)) return;
      logger.info("agent", `openclaw ${method} failed`, { talkId });
      if (/unknown talk session/i.test(plain(error)))
        closed(talkId, talk.error ?? "OpenClaw's voice stopped.");
      else
        activity.run(
          endTalk(talkId, "Your gateway stopped taking the call. Start the call again."),
        );
    }
  });

  const talkAudio = Effect.fnUntraced(function* (
    talkId: string,
    audio: string,
  ): Effect.fn.Return<void> {
    const talk = talks.get(talkId);
    if (!talk) return;
    talk.heardAt = yield* Clock.currentTimeMillis;
    yield* relay(
      talkId,
      talk,
      "talk.session.appendAudio",
      { audioBase64: audio, timestamp: talk.heardAt },
      { timeoutMs: AUDIO_ACK_MS },
    );
  });

  const talkPlayed = Effect.fnUntraced(function* (
    talkId: string,
    mark: string,
  ): Effect.fn.Return<void> {
    const talk = talks.get(talkId);
    if (!talk || !mark) return;
    talk.marks.delete(mark);
    yield* relay(talkId, talk, "talk.session.acknowledgeMark", { markName: mark });
    if (talk.marks.size === 0 && talks.has(talkId)) releaseHeld(talkId, talk);
  });

  /** Ending a call leaves what the agent was asked going: its answer still comes to the chat. */
  const endTalk = Effect.fnUntraced(function* (
    talkId: string,
    error?: string,
  ): Effect.fn.Return<void> {
    const talk = talks.get(talkId);
    if (!talk) return;
    if (error) closed(talkId, error);
    else forget(talkId);
    logger.info("agent", "openclaw talk ended", { talkId });
    yield* talk.gateway
      .request("talk.session.close", {
        sessionId: talkId,
        ...(talk.gateway.detaches ? { disposition: "detach" } : {}),
      })
      .pipe(
        Effect.catch(() => Effect.sync(() => logger.info("agent", "openclaw talk close failed"))),
      );
  });

  function forget(talkId: string): Talk | undefined {
    const talk = talks.get(talkId);
    if (!talk) return;
    talks.delete(talkId);
    for (const abort of talk.calls.values()) abort(false);
    if (talks.size === 0) {
      watchdog?.interruptUnsafe();
      watchdog = undefined;
    }
    return talk;
  }

  function closed(talkId: string, error?: string): void {
    forget(talkId)?.emit({ talkId, type: "closed", ...(error ? { error } : {}) });
  }

  /** The connection went, and its calls with it. */
  function talksLost(connection: object): void {
    for (const [talkId, talk] of talks)
      if (talk.gateway.connection === connection)
        closed(talkId, "Lost the connection to your gateway.");
  }

  function endAllTalks(): void {
    for (const talkId of talks.keys()) activity.run(endTalk(talkId));
  }

  function trackCallWork({ sessionKey, runId, stream, data }: AgentFrame): void {
    if (stream !== "lifecycle" || !runId) return;
    const phase = data?.phase;
    if (phase === "end" || phase === "error") callWork.delete(runId);
    if (phase === "start" && [...talks.values()].some((talk) => talk.sessionKey === sessionKey))
      callWork.add(runId);
  }

  function clearAudio(talkId: string, talk: Talk, talkEvent: RelayEvent["talkEvent"]): void {
    const turnId = talkEvent?.turnId;
    if (turnId && turnId !== talk.turnId) return;
    talk.turnId = null;
    talk.marks.clear();
    talk.emit({ talkId, type: "clear" });
    if (talkEvent?.type === "turn.cancelled") for (const abort of talk.calls.values()) abort(true);
    releaseHeld(talkId, talk);
  }

  const relayEvents: Record<string, (talkId: string, talk: Talk, event: RelayEvent) => void> = {
    ready: (talkId, talk) => talk.emit({ talkId, type: "ready" }),
    audio(talkId, talk, { audioBase64, talkEvent }) {
      if (!audioBase64) return;
      talk.turnId = talkEvent?.turnId?.trim() || talk.turnId;
      talk.emit({ talkId, type: "audio", audio: audioBase64 });
    },
    clear: (talkId, talk, { talkEvent }) => clearAudio(talkId, talk, talkEvent),
    mark(talkId, talk, { markName }) {
      if (!markName) return;
      talk.marks.add(markName);
      talk.emit({ talkId, type: "mark", name: markName });
    },
    transcript(talkId, talk, { role, text, final }) {
      if ((role === "user" || role === "assistant") && text)
        talk.emit({ talkId, type: "transcript", role, text, final: Boolean(final) });
    },
    toolCall: (talkId, talk, event) => activity.run(answer(talkId, talk, event)),
    toolCallCancelled: (_talkId, talk, { callId }) => settle(talk, callId, true),
    toolResult(_talkId, talk, { callId, talkEvent }) {
      const isFinal = talkEvent?.type !== "tool.progress" && talkEvent?.final !== false;
      if (isFinal) settle(talk, callId, false);
    },
    error(_talkId, talk, { message }) {
      talk.error = message ? plain(message) : undefined;
    },
    close: (talkId, talk, { reason }) =>
      closed(talkId, reason === "error" ? (talk.error ?? "OpenClaw's voice stopped.") : undefined),
  };

  function answered(frame: ChatFrame): void {
    if (frame.runId) runs.get(frame.runId)?.(frame);
  }

  function relayed(event: RelayEvent): void {
    const talkId = event.relaySessionId;
    const talk = talkId ? talks.get(talkId) : undefined;
    if (talkId && talk) ownValue(relayEvents, String(event.type))?.(talkId, talk, event);
  }

  function onTalkFrame(event: string, payload: unknown): void {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    if (event === "agent") trackCallWork(decodeAgentFrame(payload));
    if (event === "chat") answered(decodeChatFrame(payload));
    if (event === "talk.event") relayed(decodeRelayEvent(payload));
  }

  /** Nothing more goes back for this call: the gateway cancelled or answered it. */
  function settle(talk: Talk, id: string | undefined, cancelled: boolean): void {
    const callId = id?.trim();
    if (!callId) return;
    talk.settled.add(callId);
    talk.calls.get(callId)?.(false);
    if (cancelled) talk.held.delete(callId);
  }

  const submit = Effect.fnUntraced(function* (
    talkId: string,
    talk: Talk,
    callId: string,
    answer: ToolResult,
  ) {
    if (talk.settled.has(callId) || !talks.has(talkId)) return;
    // Said over the voice, an answer cuts it off: it waits until what's queued has played.
    if (!answer.willContinue && talk.marks.size > 0) {
      talk.held.set(callId, answer);
      return;
    }
    if (!answer.willContinue) talk.settled.add(callId);
    yield* talk.gateway
      .request("talk.session.submitToolResult", {
        sessionId: talkId,
        callId,
        result: answer.result,
        ...(answer.willContinue ? { options: { willContinue: true } } : {}),
      })

      .pipe(
        Effect.catch(() =>
          Effect.sync(() => logger.info("agent", "openclaw talk tool result failed")),
        ),
      );
  });

  function releaseHeld(talkId: string, talk: Talk): void {
    const held = [...talk.held];
    talk.held.clear();
    for (const [callId, answer] of held) activity.run(submit(talkId, talk, callId, answer));
  }

  const answer = Effect.fnUntraced(function* (
    talkId: string,
    talk: Talk,
    call: RelayEvent,
  ): Effect.fn.Return<void> {
    const callId = call.callId?.trim();
    if (!callId) return;
    if (call.name === CONSULT) return yield* consult(talkId, talk, callId, call);
    if (call.name === CONTROL) return yield* control(talkId, talk, callId, call);
    yield* submit(talkId, talk, callId, {
      result: { error: `Otter's calls don't have ${call.name ?? "that tool"}.` },
    });
  });

  /** "Is it done?", "stop that", "actually, do this instead": into the work this call started. */
  const control = Effect.fnUntraced(function* (
    talkId: string,
    talk: Talk,
    callId: string,
    call: RelayEvent,
  ): Effect.fn.Return<void> {
    const args = parseArgs(call.args);
    const text = [args.text, args.message, args.request, args.query].find(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    const mode = typeof args.mode === "string" && CONTROL_MODES.has(args.mode) && args.mode;
    const result = text
      ? yield* talk.gateway
          .request("talk.session.steer", {
            sessionId: talkId,
            sessionKey: talk.sessionKey,
            text: text.trim(),
            ...(mode ? { mode } : {}),
          })
          .pipe(Effect.catch((error) => Effect.succeed({ error: plain(error) })))
      : { error: "text required" };
    yield* submit(talkId, talk, callId, { result });
  });

  /**
   * What you asked, handed to the agent: it runs in the chat's session, and its answer goes back
   * to the voice to say.
   */
  const consult = Effect.fnUntraced(function* (
    talkId: string,
    talk: Talk,
    callId: string,
    call: RelayEvent,
  ): Effect.fn.Return<void> {
    const cancelled = Deferred.makeUnsafe<boolean>();
    talk.calls.set(callId, (report) => Deferred.doneUnsafe(cancelled, Effect.succeed(report)));
    try {
      if (call.forced)
        yield* submit(talkId, talk, callId, {
          result: {
            status: "working",
            tool: CONSULT,
            message:
              "Tell the person briefly that you are checking, then wait for the final OpenClaw result before answering with the actual result.",
          },
          willContinue: true,
        });
      const response = Effect.gen(function* () {
        if (Deferred.isDoneUnsafe(cancelled)) return yield* Effect.never;
        const ack = yield* talk.gateway
          .request("talk.client.toolCall", {
            sessionKey: talk.sessionKey,
            callId,
            name: CONSULT,
            args: parseArgs(call.args),
            relaySessionId: talkId,
          })
          .pipe(readRun);
        return yield* agentAnswer(talk, ack.runId);
      });
      const outcome = yield* Effect.raceFirst(Effect.result(response), Deferred.await(cancelled));
      if (typeof outcome === "boolean") {
        if (outcome)
          yield* submit(talkId, talk, callId, {
            result: { status: "cancelled", message: "Cancelled the active OpenClaw run." },
          });
      } else
        yield* submit(talkId, talk, callId, {
          result:
            outcome._tag === "Success"
              ? { result: outcome.success }
              : { error: plain(outcome.failure) },
        });
    } finally {
      talk.calls.delete(callId);
    }
  });

  /** The agent's answer to a consult: its run's final text, or why it has none. */
  function agentAnswer(talk: Talk, runId: string) {
    return Effect.callback<string, Error>((resume) => {
      runs.set(runId, (frame) => {
        if (frame.state === "error" || frame.state === "aborted") {
          resume(Effect.fail(new Error(frame.errorMessage || `OpenClaw's run ${frame.state}.`)));
          return;
        }
        if (frame.state !== "final") return;
        const text = (frame.message?.content ?? [])
          .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
          .join("\n")
          .trim();
        if (text) return resume(Effect.succeed(text));
        // A final frame without text may have a failure reason on the gateway.
        resume(
          Effect.gen(function* () {
            const ended = yield* talk.gateway
              .request("agent.wait", {
                runId,
                timeoutMs: 0,
              })
              .pipe(readCallStatus)
              .pipe(Effect.catch(() => Effect.succeed(undefined)));
            if (ended?.status === "error")
              return yield* Effect.fail(new Error(ended.error?.trim() || "OpenClaw's run failed."));
            return "OpenClaw finished with no text.";
          }),
        );
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: CONSULT_TIMEOUT_MS,
        orElse: () => Effect.fail(new Error("OpenClaw took too long.")),
      }),
      Effect.ensuring(
        Effect.sync(() => {
          runs.delete(runId);
        }),
      ),
    );
  }

  return {
    startTalk,
    talkAudio,
    talkPlayed,
    endTalk,
    talksLost,
    endAllTalks,
    onTalkFrame,
    isCallWork,
  };
}
