import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import {
  GatewayBrowserDeviceAuthLifecycle,
  GatewayProtocolClient,
  GatewayProtocolRequestError,
  type EventFrame,
  type GatewayBrowserDeviceAuthPlan,
  type GatewayBrowserDeviceIdentity,
} from "@openclaw/gateway-client/browser";
import {
  logger,
  platform,
  attempt,
  supervised,
  type AgentContext,
  type AgentActivity,
} from "@otter/core/extension-kit";
import type { OpenClawSettings } from "./settings.ts";
import {
  base64url,
  type Gateway,
  type Credentials,
  CONNECT_TIMEOUT_MS,
  SCOPES,
  holdsAll,
  REQUEST_TIMEOUT_MS,
  OTTER_SEND,
  ownerConfig,
  OTTER_OWNER,
} from "./gateway.ts";

type Events = {
  listeners: ReadonlySet<(event: EventFrame) => void>;
  closeListeners: ReadonlySet<(client: Gateway["client"]) => void>;
  reset(url: string): void;
  ready(gateway: Gateway): Promise<void>;
};

type Connection = {
  url: string;
  client: Gateway["client"];
  ready: Promise<Gateway>;
  stop: () => void;
};

export function createConnection(
  { secrets, recheck }: AgentContext,
  activity: AgentActivity,
  events: Events,
) {
  let identity: Promise<GatewayBrowserDeviceIdentity> | null = null;

  /** A saved JSON value; one that doesn't parse is absent, and the device pairs again. */
  async function saved<T>(name: string): Promise<T | null> {
    try {
      return JSON.parse((await secrets.get(name)) || "null") as T | null;
    } catch {
      return null;
    }
  }

  function deviceIdentity(): Promise<GatewayBrowserDeviceIdentity> {
    identity ??= (async () => {
      let jwk = await saved<JsonWebKey>("device-key");
      if (!jwk) {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
          "sign",
          "verify",
        ])) as CryptoKeyPair;
        jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
        await secrets.set("device-key", JSON.stringify(jwk));
      }
      const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
      const publicKey = jwk.x ?? "";
      const raw = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      );
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
      return {
        deviceId: Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""),
        publicKey,
        sign: async (payload: string) =>
          base64url(
            new Uint8Array(
              await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(payload)),
            ),
          ),
      };
    })().catch((error: unknown) => {
      identity = null;
      throw error;
    });
    return identity;
  }

  const lifecycle = new GatewayBrowserDeviceAuthLifecycle({
    loadIdentity: deviceIdentity,
    tokenStore: {
      load: () => saved("device-token"),
      store: ({ token, scopes }) => secrets.set("device-token", JSON.stringify({ token, scopes })),
      clear: () => secrets.delete("device-token"),
    },
  });

  let pairingRequest: string | null = null;

  let fullAccess: boolean | null = null;
  let fullAccessRequest: string | null = null;
  let fullAccessChanged = () => {};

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
  async function credentials(): Promise<Credentials | null> {
    const [token, bootstrapToken, deviceToken] = await Promise.all([
      secrets.get("token"),
      secrets.get("bootstrap-token"),
      saved("device-token"),
    ]);
    return token || bootstrapToken || deviceToken ? { token, bootstrapToken } : null;
  }

  async function hasCredentials(): Promise<boolean> {
    return (await credentials()) !== null;
  }

  function open(url: string, { token, bootstrapToken }: Credentials) {
    const connected = Deferred.makeUnsafe<Gateway, Error>();
    let stopped = false;
    let requestId = 0;
    let settled = false;
    let scopes: string[] = [];
    let methods: string[] = [];
    let capabilities: string[] = [];
    let lastActivity = Date.now();
    let tickMs = 30_000;
    let ticks: Fiber.Fiber<void> | undefined;
    const dropped = () => {
      if (stopped) return;
      stopped = true;
      ticks?.interruptUnsafe();
      if (current?.client === client) current = null;
      settle(new Error("Can't reach the gateway."));
      for (const listener of events.closeListeners) listener(client);
    };
    const stop = () => {
      if (stopped) return;
      dropped();
      client.stop();
    };

    // A suspended machine can miss both a socket close and the gateway's heartbeats.
    const watchTicks = (intervalMs: number) => {
      ticks?.interruptUnsafe();
      tickMs = intervalMs;
      lastActivity = Date.now();
      ticks = activity.run(
        Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(intervalMs);
            if (stopped || !client.connected) return;
            if (Date.now() - lastActivity > intervalMs * 2) {
              logger.info("agent", "openclaw gateway went quiet");
              stop();
              return;
            }
          }
        }),
      );
    };
    function settle(error: Error | null) {
      if (settled) return;
      settled = true;
      timer.interruptUnsafe();
      if (error) {
        Deferred.doneUnsafe(connected, Effect.fail(error));
        stop();
      } else
        Deferred.doneUnsafe(
          connected,
          Effect.succeed({ url, client, scopes, methods, capabilities, woke }),
        );
    }
    const woke = () => {
      if (!client.connected || Date.now() - lastActivity <= tickMs) return;
      logger.info("agent", "openclaw gateway went quiet while asleep");
      stop();
    };
    const timer = activity.after(CONNECT_TIMEOUT_MS, () =>
      settle(new Error("The gateway didn't answer.")),
    );
    const p = platform();
    const clientInfo = {
      id: "gateway-client" as const,
      mode: "ui" as const,
      displayName: `Otter (${p.kind})`,
      version: p.appVersion,
      platform: p.kind,
    };
    const client: GatewayProtocolClient<GatewayBrowserDeviceAuthPlan> = new GatewayProtocolClient({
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
      buildConnectPlan: async ({ nonce, challengeTs }) =>
        lifecycle.buildPlan({
          client: clientInfo,
          role: "operator",
          defaultScopes: (await heldScopes()) ?? SCOPES,
          token: token || undefined,
          bootstrapToken: bootstrapToken || undefined,
          preferBootstrapToken: Boolean(bootstrapToken),
          nonce,
          challengeTs,
        }),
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
      onConnectHello: async (hello, context) => {
        if (!stopped) await lifecycle.acceptHello(hello, context.plan);
      },
      onHello: (hello) => {
        if (stopped) return;
        pairingRequest = null;
        scopes = hello.auth?.scopes ?? [];
        const features = (hello as { features?: { methods?: string[]; capabilities?: string[] } })
          .features;
        methods = features?.methods ?? [];
        capabilities = features?.capabilities ?? [];
        fullAccess = holdsAll(scopes);
        watchTicks(hello.policy?.tickIntervalMs ?? 30_000);
        if (bootstrapToken)
          activity.run(
            supervised(
              "OpenClaw.paired",
              attempt(() => secrets.delete("bootstrap-token")),
            ),
          );
        settle(null);
        if (checkFailed) {
          checkFailed = false;
          recheck();
        }
        if (fullAccess) fullAccessRequest = null;
        else waitForFullAccess(client);
      },
      onConnectFailure: (error) => {
        if (stopped) return { closeCode: 1000, closeReason: "disconnected", stop: true, error };
        const details = (error as { details?: { code?: string; requestId?: string } }).details;
        pairingRequest = details?.code === "PAIRING_REQUIRED" ? (details.requestId ?? null) : null;
        settle(error);
        return { closeCode: 1000, closeReason: "connect failed", stop: true, error };
      },
      onConnectError: (error) => {
        if (stopped) return;
        pairingRequest = null;
        settle(error);
      },
      resolveClose: () => ({ retry: false, notify: false }),
      onActivity: () => {
        lastActivity = Date.now();
      },
      onClose: dropped,
      onEvent: (event) => {
        if (!stopped) for (const listener of events.listeners) listener(event);
      },
      handshake: { mode: "require-challenge", timeoutMs: CONNECT_TIMEOUT_MS },
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      reconnect: { initialMs: 1_000, multiplier: 2, maxMs: 30_000 },
    });
    const ready = Effect.runPromise(Deferred.await(connected));
    const connection = { url, ready, client, stop };
    current = connection;
    try {
      client.start();
    } catch (error) {
      settle(error instanceof Error ? error : new Error(String(error)));
    }
    return connection;
  }

  async function gateway(settings: OpenClawSettings): Promise<Gateway> {
    const { url } = settings;
    const reset = resets;
    const creds = await credentials();
    if (
      activity.closed ||
      reset !== resets ||
      !url ||
      (destination && url !== destination) ||
      !creds
    )
      throw new Error("not_configured");
    stopWakeWatch ??= platform().onResume(() => {
      void current?.ready.then((g) => g.woke()).catch(() => {});
    });
    if (current?.url === url) return current.ready;
    current?.stop();
    const connection = open(url, creds);
    activity.run(
      supervised(
        "OpenClaw.connected",
        Effect.gen(function* () {
          const result = yield* Effect.result(attempt(() => connection.ready));
          if (result._tag === "Success" && current === connection)
            yield* attempt(() => events.ready(result.success));
        }),
      ),
    );
    return connection.ready;
  }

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

  async function heldScopes(): Promise<string[] | null> {
    const stored = await saved<{ scopes?: string[] }>("device-token");
    return stored?.scopes?.length ? stored.scopes : null;
  }

  async function allowFullAccess(settings: OpenClawSettings, changed: () => void): Promise<void> {
    const g = await gateway(settings);
    if (holdsAll(g.scopes)) return;
    const { requestId } = await g.client.request<{ requestId: string }>(
      "device.scopes.requestUpgrade",
      { scopes: [...new Set([...g.scopes, ...SCOPES])] },
    );
    if (current?.client !== g.client) throw new Error("detached");
    fullAccessRequest = requestId;
    fullAccessChanged = changed;
    changed();
    waitForFullAccess(g.client);
  }

  /** Waits on the pending upgrade on this connection; one that drops leaves it pending for the next. */
  function waitForFullAccess(client: Gateway["client"]): void {
    const requestId = fullAccessRequest;
    if (!requestId) return;
    const done = () => {
      if (fullAccessRequest !== requestId) return;
      fullAccessRequest = null;
      fullAccessChanged();
    };
    client
      .request<{ status: string; deviceToken?: string; scopes?: string[] }>(
        "device.scopes.waitUpgrade",
        { requestId },
        { timeoutMs: null },
      )
      .then(async (result) => {
        if (current?.client !== client || fullAccessRequest !== requestId) return;
        logger.info("agent", "openclaw full access upgrade", { status: result.status });
        done();
        if (result.status !== "approved" || !result.deviceToken) return;
        await secrets.set(
          "device-token",
          JSON.stringify({ token: result.deviceToken, scopes: result.scopes ?? [] }),
        );
        if (current?.client === client) disconnect();
      })
      .catch((error: unknown) => {
        if (current?.client !== client) return;
        logger.info("agent", "openclaw full access upgrade failed", { error: String(error) });
        if (error instanceof GatewayProtocolRequestError) done();
      });
  }

  /**
   * Whether what you send goes through the Otter plugin as the gateway's owner: null without
   * the plugin, or without the full access its method needs.
   */
  async function ownerAllowed(): Promise<boolean | null> {
    const g = await current?.ready.catch(() => null);
    if (!g?.methods.includes(OTTER_SEND) || !holdsAll(g.scopes)) return null;
    let listed = ownerListed.get(g);
    if (!listed) {
      listed = ownerConfig(g).then((config) => config.listed);
      ownerListed.set(g, listed);
      listed.catch(() => ownerListed.delete(g));
    }
    return listed.catch(() => null);
  }

  const ownerListed = new WeakMap<Gateway, Promise<boolean>>();

  /** Lists the Otter plugin's sender in `commands.ownerAllowFrom` (beside any owners there are), and lets it brief the agent. */
  async function allowOwner(settings: OpenClawSettings): Promise<void> {
    const g = await gateway(settings);
    const { listed, owners, hash } = await ownerConfig(g);
    ownerListed.delete(g);
    if (listed) return;
    const listedOwners = owners.some((entry) => String(entry).trim() === OTTER_OWNER)
      ? owners
      : [...owners, OTTER_OWNER];
    await g.client.request("config.patch", {
      raw: JSON.stringify({
        commands: { ownerAllowFrom: listedOwners },
        plugins: { entries: { otter: { hooks: { allowConversationAccess: true } } } },
      }),
      baseHash: hash,
      replacePaths: ["commands.ownerAllowFrom"],
      note: "Otter: what you send from Otter is the owner's, and the agent knows Otter's chats",
    });
    logger.info("agent", "openclaw owner allowed");
  }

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
    async settingsView() {
      return {
        hasToken: await hasCredentials(),
        pairingRequest,
        fullAccess: { allowed: fullAccess, request: fullAccessRequest },
        owner: await ownerAllowed(),
      };
    },
    close() {
      resets++;
      stopWakeWatch?.();
      stopWakeWatch = null;
      disconnect();
    },
  };
}
