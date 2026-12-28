import {
  ProviderOffline,
  ProviderTimedOut,
  ProviderSignedOut,
  type ProviderFailure,
  type OperationFailed,
} from "@otter/contracts/failures";
import {
  connectionFailure,
  providerFailure,
  logger,
  Device,
  bindCallback,
  attempt,
  evaluate,
  supervised,
  type AgentContext,
  type AgentActivity,
} from "@otter/core/extension-kit";
import { rowSchema, decodeEvent, strings, type GatewayEvent } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";

import * as Semaphore from "effect/Semaphore";

import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import {
  GatewayBrowserDeviceAuthLifecycle,
  GatewayProtocolClient,
  GatewayProtocolRequestError,
  type GatewayBrowserDeviceAuthPlan,
  type GatewayBrowserDeviceIdentity,
} from "@openclaw/gateway-client/browser";
import type { OpenClawSettings } from "./settings.ts";
import {
  base64url,
  gatewayRefusal,
  NotConfigured,
  read,
  decodeFailureDetails,
  type Gateway,
  type ConnectionFailure,
  type Credentials,
  CONNECT_TIMEOUT_MS,
  SCOPES,
  holdsAll,
  REQUEST_TIMEOUT_MS,
  OTTER_SEND,
  ownerConfig,
  OTTER_OWNER,
} from "./gateway.ts";

const helloSchema = S.Struct({
  auth: S.optional(S.Struct({ scopes: strings })).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  features: S.optional(
    S.Struct({
      methods: strings,
      capabilities: strings,
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  policy: S.optional(
    S.Struct({
      tickIntervalMs: S.Finite.check(S.isGreaterThan(0)).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(30_000))),
        S.withDecodingDefaultType(Effect.succeed(30_000)),
      ),
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
}).pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))));
type Events = {
  listeners: ReadonlySet<(event: GatewayEvent) => void>;
  closeListeners: ReadonlySet<(client: Gateway["client"]) => void>;
  reset(url: string): void;
  ready(gateway: Gateway): Effect.Effect<void, Error>;
};

type Connection = {
  url: string;
  client: Gateway["client"];
  ready: Effect.Effect<Gateway, ProviderFailure>;
  stop: () => void;
};

const decodeDeviceToken = S.decodeUnknownEffect(
  S.StructWithRest(S.Struct({ token: S.String, scopes: strings }), [rowSchema]),
);

const decodeDeviceKey = S.decodeUnknownEffect(
  S.StructWithRest(
    S.Struct({
      kty: S.String,
      crv: S.String,
      d: S.String,
      x: S.String,
      ext: S.optional(S.Boolean),
      key_ops: S.optional(S.mutable(S.Array(S.String))),
    }),
    [rowSchema],
  ),
);

const decodeHello = S.decodeUnknownSync(helloSchema);

const readPairRequest = read(S.Struct({ requestId: S.String }));

const readPairStatus = read(
  S.Struct({
    status: S.String,
    deviceToken: S.optional(S.String),
    scopes: strings,
  }),
);

export function createConnection(
  { secrets, recheck }: AgentContext,
  activity: AgentActivity,
  events: Events,
) {
  let identity: GatewayBrowserDeviceIdentity | undefined;
  const deviceLock = Semaphore.makeUnsafe(1);
  const saved = <A>(name: string, decode: (value: unknown) => Effect.Effect<A, S.SchemaError>) =>
    Effect.suspend(() => secrets.get(name)).pipe(
      Effect.flatMap((raw) => evaluate((): unknown => JSON.parse(raw || "null"))),
      Effect.flatMap(decode),
      Effect.catch(() => Effect.succeed(null)),
    );
  const deviceToken = saved("device-token", decodeDeviceToken);
  const deviceIdentity = Effect.gen(function* (): Effect.fn.Return<
    GatewayBrowserDeviceIdentity,
    Error
  > {
    if (identity) return identity;
    let jwk: JsonWebKey | null = yield* saved("device-key", decodeDeviceKey);
    if (!jwk) {
      const pair = yield* attempt(() =>
        crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]),
      );
      if (!("privateKey" in pair))
        return yield* Effect.fail(new Error("Could not create a device key."));
      const exported = yield* attempt(() => crypto.subtle.exportKey("jwk", pair.privateKey));
      yield* Effect.uninterruptible(secrets.set("device-key", JSON.stringify(exported)));
      jwk = exported;
    }
    const key = yield* attempt(() =>
      crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]),
    );
    const publicKey = jwk.x ?? "";
    const raw = yield* evaluate(() =>
      Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      ),
    );
    const digest = new Uint8Array(yield* attempt(() => crypto.subtle.digest("SHA-256", raw)));
    identity = {
      deviceId: Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""),
      publicKey,
      sign: (payload) =>
        activity.promise(
          attempt(() =>
            crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(payload)),
          ).pipe(Effect.map((bytes) => base64url(new Uint8Array(bytes)))),
        ),
    };
    return identity;
  }).pipe(deviceLock.withPermits(1), Effect.uninterruptible);
  const lifecycle = new GatewayBrowserDeviceAuthLifecycle({
    loadIdentity: () => activity.promise(deviceIdentity),
    tokenStore: {
      load: () => activity.promise(deviceToken),
      store: ({ token, scopes }) =>
        activity.promise(
          Effect.suspend(() => secrets.set("device-token", JSON.stringify({ token, scopes }))),
        ),
      clear: () => activity.promise(Effect.suspend(() => secrets.delete("device-token"))),
    },
  });

  let pairingRequest: string | null = null;

  let fullAccess: boolean | null = null;
  let fullAccessRequest: string | null = null;
  let fullAccessChanged = Effect.void;

  let current: Connection | null = null;
  let stopWakeWatch: (() => void) | null = null;
  /**
   * The last status check couldn't reach the gateway (the phone was just back from the
   * background, the network changing): the next connection checks it again, as nothing else would.
   */
  let checkFailed = false;
  /** Connections reset for new credentials: what was retrying for the old ones stops. */
  let resets = 0;
  let destination: string | undefined;
  const credentials = Effect.gen(function* (): Effect.fn.Return<Credentials | null, Error> {
    const [token, bootstrapToken, device] = yield* Effect.all(
      [secrets.get("token"), secrets.get("bootstrap-token"), deviceToken],
      { concurrency: "unbounded" },
    );
    return token || bootstrapToken || device ? { token, bootstrapToken } : null;
  });
  const hasCredentials = Effect.map(credentials, (value) => value !== null);
  const open = Effect.fnUntraced(function* (url: string, { token, bootstrapToken }: Credentials) {
    const connected = Deferred.makeUnsafe<Gateway, ProviderFailure>();
    let stopped = false;
    let requestId = 0;
    let settled = false;
    let scopes: string[] = [];
    let methods: string[] = [];
    let capabilities: string[] = [];
    let lastActivity = activity.now();
    let tickMs = 30_000;
    let ticks: Fiber.Fiber<void> | undefined;
    const scope = yield* Scope.fork(activity.scope);
    const pending = new Set<Deferred.Deferred<unknown, ProviderFailure>>();
    const client: Gateway["client"] = {
      request: Effect.fnUntraced(function* (method, params, options): Effect.fn.Return<
        unknown,
        ProviderFailure | OperationFailed
      > {
        if (stopped)
          return yield* Effect.fail(new ProviderOffline({ message: "gateway client stopped" }));
        const answer = Deferred.makeUnsafe<unknown, ProviderFailure>();
        pending.add(answer);
        try {
          const work = attempt((signal) =>
            protocol.request(method, params, { ...options, signal }),
          ).pipe(
            Effect.mapError((error) => {
              if (error instanceof GatewayProtocolRequestError)
                return gatewayRefusal(error, activity.now());
              if ("code" in error && error.code === "CLIENT_TIMEOUT")
                return new ProviderTimedOut({ message: error.message });
              if (error.name === "GatewayPayloadLimitError")
                return gatewayRefusal(error, activity.now());
              return connectionFailure(error);
            }),
          );
          yield* Effect.forkChild(Deferred.complete(answer, work), { startImmediately: true });
          return yield* Deferred.await(answer);
        } finally {
          pending.delete(answer);
        }
      }),
    };
    const dropped = () => {
      if (stopped) return;
      stopped = true;
      for (const answer of pending)
        Deferred.doneUnsafe(
          answer,
          Effect.fail(new ProviderOffline({ message: "gateway client stopped" })),
        );
      activity.run(Scope.close(scope, Exit.void));
      if (current?.client === client) current = null;
      settle(new ProviderOffline({ message: "Can't reach the gateway." }));
      for (const listener of events.closeListeners) listener(client);
    };

    // A suspended machine can miss both a socket close and the gateway's heartbeats.
    const watchTicks = (intervalMs: number) => {
      ticks?.interruptUnsafe();
      tickMs = intervalMs;
      lastActivity = activity.now();
      ticks = activity.run(
        Effect.sync(() => {
          if (stopped || !protocol.connected) return false;
          if (activity.now() - lastActivity <= intervalMs * 2) return true;
          logger.info("agent", "openclaw gateway went quiet");
          dropped();
          return false;
        }).pipe(
          Effect.delay(intervalMs),
          Effect.repeat({ while: (alive) => alive }),
          Effect.asVoid,
        ),
      );
    };
    function settle(error: ProviderFailure | null) {
      if (settled) return;
      settled = true;
      timer.interruptUnsafe();
      if (error) {
        Deferred.doneUnsafe(connected, Effect.fail(error));
        dropped();
      } else
        Deferred.doneUnsafe(
          connected,
          Effect.succeed({ url, client, scopes, methods, capabilities, woke }),
        );
    }
    const woke = () => {
      if (!protocol.connected || activity.now() - lastActivity <= tickMs) return;
      logger.info("agent", "openclaw gateway went quiet while asleep");
      dropped();
    };
    const timer = activity.after(CONNECT_TIMEOUT_MS, () =>
      settle(new ProviderTimedOut({ message: "The gateway didn't answer." })),
    );
    const p = yield* Device;
    const clientInfo = {
      id: "gateway-client" as const,
      mode: "ui" as const,
      displayName: `Otter (${p.kind})`,
      version: p.appVersion,
      platform: p.kind,
    };
    const protocol: GatewayProtocolClient<GatewayBrowserDeviceAuthPlan> = yield* evaluate(
      () =>
        new GatewayProtocolClient<GatewayBrowserDeviceAuthPlan>({
          createSocket: (on) => {
            const socket = new WebSocket(url);
            socket.addEventListener("open", () => on.open());
            socket.addEventListener("message", (event) => on.message(String(event.data)));
            socket.addEventListener("close", (event) => on.close(event.code, event.reason));
            socket.addEventListener("error", () => on.error(new Error("Can't reach the gateway.")));
            return {
              isOpen: () => socket.readyState === WebSocket.OPEN,
              send: (data) => socket.send(data),
              close: (code, reason) => socket.close(code, reason),
            };
          },
          createRequestId: () => `otter-mail-${++requestId}`,
          buildConnectPlan: ({ nonce, challengeTs }) =>
            activity.promise(
              Effect.flatMap(deviceToken, (stored) =>
                attempt(() =>
                  lifecycle.buildPlan({
                    client: clientInfo,
                    role: "operator",
                    defaultScopes: stored?.scopes.length ? stored.scopes : SCOPES,
                    token: token || undefined,
                    bootstrapToken: bootstrapToken || undefined,
                    preferBootstrapToken: Boolean(bootstrapToken),
                    nonce,
                    challengeTs,
                  }),
                ),
              ),
            ),
          buildConnectParams: (plan) => ({
            minProtocol: 4,
            maxProtocol: 4,
            client: clientInfo,
            role: plan.role,
            scopes: plan.scopes,
            caps: ["tool-events", "exec-approvals", "plugin-approvals"],
            auth: plan.auth,
            device: plan.device,
          }),
          onConnectHello: (hello, context) =>
            stopped ? undefined : lifecycle.acceptHello(hello, context.plan),
          onHello: bindCallback((hello) => {
            if (stopped) return;
            pairingRequest = null;
            const parsed = decodeHello(hello);
            scopes = parsed.auth?.scopes ?? [];
            methods = parsed.features?.methods ?? [];
            capabilities = parsed.features?.capabilities ?? [];
            fullAccess = holdsAll(scopes);
            watchTicks(parsed.policy?.tickIntervalMs ?? 30_000);
            if (bootstrapToken)
              activity.run(
                supervised(
                  "OpenClaw.paired",
                  Effect.uninterruptible(secrets.delete("bootstrap-token")),
                ),
              );
            settle(null);
            if (checkFailed) {
              checkFailed = false;
              recheck();
            }
            if (fullAccess) fullAccessRequest = null;
            else waitForFullAccess(client);
          }),
          onConnectFailure: bindCallback((error) => {
            if (stopped) return { closeCode: 1000, closeReason: "disconnected", stop: true, error };
            const details = Option.getOrUndefined(decodeFailureDetails(error))?.details;
            pairingRequest =
              details?.code === "PAIRING_REQUIRED" ? (details.requestId ?? null) : null;
            settle(gatewayRefusal(error, activity.now()));
            return { closeCode: 1000, closeReason: "connect failed", stop: true, error };
          }),
          onConnectError: bindCallback((error) => {
            if (stopped) return;
            pairingRequest = null;
            settle(
              /token|unauthori[sz]ed/i.test(error.message)
                ? new ProviderSignedOut({ message: error.message })
                : connectionFailure(error),
            );
          }),
          resolveClose: () => ({ retry: false, notify: false }),
          onActivity: () => {
            lastActivity = activity.now();
          },
          onClose: bindCallback(dropped),
          onEvent: bindCallback((event) => {
            if (stopped) return;
            const parsed = decodeEvent(event);
            if (Option.isNone(parsed)) return;
            // The gateway lists its methods only on connecting, and lets devices in before its
            // plugins have loaded: without Otter's, connect again to hear of it.
            if (parsed.value.event === "plugins.changed" && !methods.includes(OTTER_SEND)) {
              logger.info("agent", "openclaw plugins changed");
              dropped();
              return;
            }
            for (const listener of events.listeners) listener(parsed.value);
          }),
          handshake: { mode: "require-challenge", timeoutMs: CONNECT_TIMEOUT_MS },
          requestTimeoutMs: REQUEST_TIMEOUT_MS,
          reconnect: { initialMs: 1_000, multiplier: 2, maxMs: 30_000 },
        }),
    ).pipe(Effect.tapError(() => Effect.sync(() => timer.interruptUnsafe())));
    const ready = Deferred.await(connected);
    const connection = { url, ready, client, stop: dropped };
    current = connection;
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        ticks?.interruptUnsafe();
        protocol.stop();
      }),
    );
    yield* evaluate(() => protocol.start()).pipe(
      Effect.catch((error) => Effect.sync(() => settle(connectionFailure(error)))),
    );
    return connection;
  });

  const gateway = Effect.fnUntraced(function* (
    settings: OpenClawSettings,
  ): Effect.fn.Return<Gateway, ConnectionFailure> {
    const { url } = settings;
    const reset = resets;
    const creds = yield* credentials.pipe(Effect.mapError(providerFailure));
    if (
      activity.closed ||
      reset !== resets ||
      !url ||
      (destination && url !== destination) ||
      !creds
    )
      return yield* Effect.fail(new NotConfigured());
    stopWakeWatch ??= (yield* Device).onResume(() => {
      if (current)
        activity.run(
          current.ready.pipe(
            Effect.map((g) => g.woke()),
            Effect.ignore,
          ),
        );
    });
    if (current?.url === url) return yield* current.ready;
    current?.stop();
    const connection = yield* open(url, creds).pipe(Effect.mapError(providerFailure));
    activity.run(
      supervised(
        "OpenClaw.connected",
        Effect.gen(function* () {
          const result = yield* Effect.result(connection.ready);
          if (result._tag === "Success" && current === connection)
            yield* events.ready(result.success);
        }),
      ),
    );
    return yield* connection.ready;
  });

  function disconnect() {
    current?.stop();
  }

  function reset(url: string) {
    resets++;
    destination = url;
    events.reset(url);
    disconnect();
    pairingRequest = null;
    fullAccess = null;
    fullAccessRequest = null;
  }

  const allowFullAccess = Effect.fnUntraced(function* (
    settings: OpenClawSettings,
    changed: Effect.Effect<void>,
  ) {
    const g = yield* gateway(settings);
    if (holdsAll(g.scopes)) return;
    const { requestId } = yield* g.client
      .request("device.scopes.requestUpgrade", { scopes: [...new Set([...g.scopes, ...SCOPES])] })
      .pipe(readPairRequest);
    if (current?.client !== g.client) return yield* Effect.fail(new Error("detached"));
    fullAccessRequest = requestId;
    fullAccessChanged = changed;
    activity.run(changed);
    waitForFullAccess(g.client);
  });

  /** Waits on the pending upgrade on this connection; one that drops leaves it pending for the next. */
  function waitForFullAccess(client: Gateway["client"]): void {
    const requestId = fullAccessRequest;
    if (!requestId) return;
    const done = () => {
      if (fullAccessRequest !== requestId) return;
      fullAccessRequest = null;
      activity.run(fullAccessChanged);
    };
    activity.run(
      Effect.gen(function* (): Effect.fn.Return<void, ProviderFailure | OperationFailed> {
        const result = yield* client
          .request("device.scopes.waitUpgrade", { requestId }, { timeoutMs: null })
          .pipe(readPairStatus);
        if (current?.client !== client || fullAccessRequest !== requestId) return;
        done();
        if (result.status !== "approved" || !result.deviceToken) return;
        yield* Effect.uninterruptible(
          secrets.set(
            "device-token",
            JSON.stringify({ token: result.deviceToken, scopes: result.scopes }),
          ),
        ).pipe(Effect.mapError(providerFailure));
        if (current?.client === client) disconnect();
      }).pipe(
        Effect.catchTag("ProviderRefused", () =>
          Effect.sync(() => {
            if (current?.client === client) done();
          }),
        ),
        Effect.catch(() =>
          Effect.sync(() => logger.info("agent", "openclaw full access upgrade failed")),
        ),
      ),
    );
  }

  /**
   * Whether what you send goes through the Otter plugin as the gateway's owner: null without
   * the plugin, or without the full access its method needs.
   */
  const ownerListed = new WeakMap<Gateway, Effect.Effect<boolean, Error>>();
  const ownerAllowed = Effect.gen(function* () {
    if (!current) return null;
    const g = yield* current.ready.pipe(Effect.catch(() => Effect.succeed(null)));
    if (!g?.methods.includes(OTTER_SEND) || !holdsAll(g.scopes)) return null;
    const cached = ownerListed.get(g);
    if (cached) return yield* cached.pipe(Effect.catch(() => Effect.succeed(null)));
    const listed = yield* Effect.cached(
      ownerConfig(g).pipe(
        Effect.map((config) => config.listed),
        Effect.tapError(() => Effect.sync(() => ownerListed.delete(g))),
      ),
    );
    ownerListed.set(g, listed);
    return yield* listed.pipe(Effect.catch(() => Effect.succeed(null)));
  });

  /** Lists the Otter plugin's sender in `commands.ownerAllowFrom` (beside any owners there are), and lets it brief the agent. */
  const allowOwner = Effect.fnUntraced(function* (settings: OpenClawSettings) {
    const g = yield* gateway(settings);
    const { listed, owners, hash } = yield* ownerConfig(g);
    ownerListed.delete(g);
    if (listed) return;
    const listedOwners = owners.some((entry) => String(entry).trim() === OTTER_OWNER)
      ? owners
      : [...owners, OTTER_OWNER];
    yield* g.client.request("config.patch", {
      raw: JSON.stringify({
        commands: { ownerAllowFrom: listedOwners },
        plugins: { entries: { otter: { hooks: { allowConversationAccess: true } } } },
      }),
      baseHash: hash,
      replacePaths: ["commands.ownerAllowFrom"],
      note: "Otter: what you send from Otter is the owner's, and the agent knows Otter's chats",
    });
    logger.info("agent", "openclaw owner allowed");
  });

  return {
    gateway,
    reset,
    allowFullAccess,
    allowOwner,
    hasCredentials,
    get current() {
      return current;
    },
    get version() {
      return resets;
    },
    set checkFailed(failed: boolean) {
      checkFailed = failed;
    },
    settingsView: Effect.gen(function* () {
      return {
        hasToken: yield* hasCredentials,
        pairingRequest,
        fullAccess: { allowed: fullAccess, request: fullAccessRequest },
        owner: yield* ownerAllowed,
      };
    }),
    close() {
      resets++;
      stopWakeWatch?.();
      stopWakeWatch = null;
      disconnect();
    },
  };
}
