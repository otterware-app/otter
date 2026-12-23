import { backendState, bindCallback, captureBackend, captureContext } from "../scope.ts";
import type { RelaySocket } from "../platform.ts";
import { deviceInfo } from "../services.ts";
import * as S from "effect/Schema";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import { evaluate } from "../effects.ts";
import { supervised } from "../background.ts";
import { createPresence } from "./presence.ts";

import { logger } from "../logger.ts";

import { getOtterUser, getSessionToken } from "./otter-account.ts";

const eventSchema = S.Union([
  S.Struct({ type: S.Literal("mail"), email: S.String }),
  S.Struct({ type: S.Literal("calendar"), email: S.String }),
  S.Struct({ type: S.Literal("accounts") }),
  S.Struct({ type: S.Literal("agent-sync") }),
  S.Struct({ type: S.Literal("drive") }),
  S.Struct({
    type: S.Literal("agent"),
    pointer: S.Struct({
      kind: S.Literals(["message", "approval", "question", "finished"]),
      sessionKey: S.optional(S.NullOr(S.String)),
    }),
  }),
]);
export type RealtimeEvent = typeof eventSchema.Type;
export type RealtimeState = "off" | "connecting" | "live";

export type RealtimeHandlers = {
  onConnected: () => void;
  onEvent: (event: RealtimeEvent) => void;
  onStateChange: (state: RealtimeState) => void;
  /**
   * A connection failed before it opened: offline, or the relay refused the
   * session (the upgrade doesn't say which). Worth checking the session.
   */
  onRefused: () => void;
};

const CONNECT_TIMEOUT_MS = 20_000;
const PING_EVERY_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 60_000;

type ReactNativeWebSocket = new (
  url: string,
  protocols: string[] | undefined,
  options: { headers: Record<string, string> },
) => WebSocket;

function openSocket(): RelaySocket {
  const { openRelaySocket } = deviceInfo();
  if (openRelaySocket) return openRelaySocket();
  // A browser sends its cookie. The desktop and the phone send their bearer
  // token as a request header, which the DOM typings don't know: Node's
  // WebSocket takes the options in the second argument, React Native's in the
  // third, after the protocols.
  const url = `${deviceInfo().relayUrl.replace(/^http/, "ws")}/v1/events`;
  const token = getSessionToken();
  const headers = { Authorization: `Bearer ${token}` };
  return !token
    ? new WebSocket(url)
    : deviceInfo().kind === "mobile"
      ? new (WebSocket as unknown as ReactNativeWebSocket)(url, undefined, { headers })
      : new WebSocket(url, { headers } as unknown as string[]);
}
const readEvent = S.decodeUnknownSync(eventSchema);

export const realtime = backendState(() => {
  let handlers: RealtimeHandlers | null = null;
  let stopWatchingResume: (() => void) | null = null;
  let stopWatchingPresence: (() => void) | null = null;
  let socket: RelaySocket | null = null;
  let state: RealtimeState = "off";
  let connection: Fiber.Fiber<void, Error> | null = null;
  let owner: string | undefined;

  let watch: object | undefined;
  const current = captureBackend();
  const run = Effect.runForkWith(captureContext());
  const presence = createPresence(() => (socket?.readyState === WebSocket.OPEN ? socket : null));

  function setState(next: RealtimeState): void {
    if (next === state) return;
    state = next;
    handlers?.onStateChange(next);
  }

  function release(ws: RelaySocket) {
    if (socket === ws) socket = null;
    if (ws.readyState <= WebSocket.OPEN) ws.close(1000);
  }

  const listen = (onOpen: () => void) =>
    Effect.scoped(
      Effect.gen(function* () {
        const ws = yield* Effect.acquireRelease(evaluate(openSocket), (ws) =>
          Effect.sync(() => release(ws)),
        );
        socket = ws;
        const opened = yield* Deferred.make<void>();
        const closed = yield* Deferred.make<number>();
        let pong: Deferred.Deferred<void> | undefined;
        ws.addEventListener(
          "open",
          bindCallback(() => {
            if (!current() || socket !== ws) return;
            onOpen();
            setState("live");
            presence.sayWatching();
            Deferred.doneUnsafe(opened, Effect.void);
            handlers?.onConnected();
          }),
        );
        ws.addEventListener(
          "message",
          bindCallback((message) => {
            if (!current() || socket !== ws) return;
            const text = String(message.data);
            if (text === "pong") {
              if (pong) Deferred.doneUnsafe(pong, Effect.void);
              return;
            }
            try {
              handlers?.onEvent(readEvent(JSON.parse(text)));
            } catch (error) {
              logger.failure("realtime", "Bad event", error);
            }
          }),
        );
        ws.addEventListener(
          "close",
          bindCallback((event) => {
            if (socket === ws) Deferred.doneUnsafe(closed, Effect.succeed(event.code));
          }),
        );

        const heartbeat = Effect.gen(function* () {
          const ready = yield* Deferred.await(opened).pipe(
            Effect.timeoutOption(CONNECT_TIMEOUT_MS),
          );
          if (Option.isNone(ready)) {
            Deferred.doneUnsafe(closed, Effect.succeed(1006));
            return;
          }
          while (true) {
            yield* Effect.sleep(PING_EVERY_MS);
            if (!current() || socket !== ws) return;
            pong = yield* Deferred.make<void>();
            const sent = yield* Effect.result(
              evaluate(() => {
                ws.send("ping");
                presence.heartbeat();
              }),
            );
            if (
              sent._tag === "Failure" ||
              Option.isNone(yield* Deferred.await(pong).pipe(Effect.timeoutOption(PONG_TIMEOUT_MS)))
            ) {
              logger.info("realtime", "No pong, reconnecting");
              Deferred.doneUnsafe(closed, Effect.succeed(1006));
              return;
            }
          }
        });
        yield* Effect.forkScoped(heartbeat);
        const code = yield* Deferred.await(closed);
        logger.info("realtime", "Disconnected", { code });
      }),
    );

  const following = () => current() && !!owner && getOtterUser()?.id === owner;
  const followSocket = Effect.gen(function* () {
    let failures = 0;
    while (following()) {
      if (!handlers) return;
      setState("connecting");
      let opened = false;
      const result = yield* Effect.result(
        listen(() => {
          opened = true;
          failures = 0;
        }),
      );
      if (result._tag === "Failure") logger.failure("realtime", "Couldn't connect", result.failure);
      setState("connecting");
      if (!opened) handlers?.onRefused();
      const delay = Math.min(RETRY_BASE_MS * 2 ** failures++, RETRY_MAX_MS);
      yield* Effect.sleep(delay * (0.8 + (yield* Random.next) * 0.4));
    }
  });

  function disconnect() {
    const fiber = connection;
    connection = null;
    // Ignore late events even if the native socket closes asynchronously.
    socket = null;
    fiber?.interruptUnsafe();
  }

  function reconnectNow() {
    disconnect();
    if (handlers) connection = run(supervised("Identity.realtime", followSocket));
  }

  function start(next: RealtimeHandlers) {
    const id = getOtterUser()?.id;
    if (owner !== undefined && owner !== id) stop();
    owner = id;
    handlers = next;
    if (!watch) {
      const started = (watch = {});
      const active = () => watch === started && following();
      stopWatchingResume = deviceInfo().onResume(
        bindCallback(() => {
          if (active()) reconnectNow();
        }),
      );
      stopWatchingPresence =
        deviceInfo().onPresence?.(
          bindCallback((activeNow) => {
            if (active()) presence.setSystemPresence(activeNow);
          }),
        ) ?? null;
    }
    reconnectNow();
  }

  function stop() {
    watch = undefined;
    disconnect();
    presence.forgetPresence();
    owner = undefined;
    const releases = [stopWatchingResume, stopWatchingPresence];
    stopWatchingResume = null;
    stopWatchingPresence = null;
    for (const release of releases) {
      try {
        release?.();
      } catch (error) {
        logger.failure("realtime", "Couldn't stop watching device activity", error);
      }
    }
    setState("off");
    handlers = null;
  }

  return {
    start,
    stop,
    get state() {
      return state;
    },
    setWatching: presence.setWatching,
    setWindowPresence: presence.setWindowPresence,
    noteAgentSent: presence.noteAgentSent,
    noteAgentResolved: presence.noteAgentResolved,
  };
});
