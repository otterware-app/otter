import * as Effect from "effect/Effect";
import { testClock, setTestHost, type Platform } from "@otter/core/testing";
import type { ChatEvent } from "@otter/core/extension-kit";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { OpenClawProvider } from "./openclaw.ts";
import type { OpenClawSettings } from "./settings.ts";
import { testAgent } from "./test-agent.ts";

type Options = {
  createSocket: (on: Record<string, () => void>) => unknown;
  onHello: (hello: object) => void;
  onConnectFailure: (error: Error) => unknown;
  onConnectError: (error: Error) => void;
  onActivity: () => void;
  onClose: () => void;
  onEvent: (event: { event: string; payload: unknown }) => void;
};

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  loadIdentity: vi.fn<() => Promise<{ deviceId: string }>>(),
  hello: {} as object,
  fail: null as null | { failure?: Error; error?: Error },
  deferHello: false,
  clients: [] as { options: Options; connected: boolean }[],
  urls: [] as string[],
  onEvent: (_event: { event: string; payload: unknown }) => {},
  wake: () => {},
}));
setTestHost({
  kind: "desktop",
  appVersion: "test",
  log: () => {},
  onResume: (listener: () => void) => {
    fixture.wake = listener;
    return () => {};
  },
} as unknown as Platform);
vi.mock("@openclaw/gateway-client/browser", () => ({
  GatewayBrowserDeviceAuthLifecycle: class {
    constructor(options: { loadIdentity: () => Promise<{ deviceId: string }> }) {
      fixture.loadIdentity.mockImplementation(options.loadIdentity);
    }
    buildPlan = vi.fn();
    acceptHello = vi.fn();
  },
  GatewayProtocolRequestError: class extends Error {
    code?: string;
    details?: unknown;
    constructor(error: { message?: string; code?: string; details?: unknown }) {
      super(error.message);
      this.code = error.code;
      this.details = error.details;
    }
  },
  GatewayProtocolClient: class {
    connected = false;
    constructor(public options: Options) {
      fixture.clients.push(this);
    }
    start() {
      this.options.createSocket({});
      if (fixture.fail?.failure) return void this.options.onConnectFailure(fixture.fail.failure);
      if (fixture.fail?.error) return this.options.onConnectError(fixture.fail.error);
      fixture.onEvent = this.options.onEvent;
      this.connected = true;
      if (!fixture.deferHello) this.options.onHello(fixture.hello);
    }
    stop() {
      this.connected = false;
    }
    request = (...args: unknown[]) => fixture.request(...args);
  },
}));
vi.stubGlobal(
  "WebSocket",
  class {
    constructor(url: string) {
      fixture.urls.push(url);
    }
    addEventListener() {}
  },
);
const { createOpenClaw } = await import("./openclaw.ts");
const settings = { url: "wss://gateway.test" } as OpenClawSettings;
let agent: ReturnType<typeof testAgent>;
let openclaw: OpenClawProvider;
const pairingRequest = async () =>
  (await time.run(openclaw.settingsView!(settings))).pairingRequest;

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  await time.run(time.clock.setTime(Date.parse("2026-11-09T10:00:00Z")));
  agent = testAgent();
  openclaw = time.sync(Effect.sync(() => createOpenClaw(agent)));
  fixture.hello = {};
  fixture.fail = null;
  fixture.deferHello = false;
  fixture.clients = [];
  fixture.urls = [];
});
afterEach(() => {
  openclaw.shutdown();
  fixture.request.mockReset();
  fixture.request.mockImplementation(async () => ({}));
  return time.close();
});

const sent = { role: "user", content: "Hi", __openclaw: { idempotencyKey: "req-1:user" } };
const running = { messages: [sent], sessionInfo: { hasActiveRun: true } };
const missing = { messages: [], sessionInfo: { hasActiveRun: false } };

let history: () => unknown = () => running;
function gateway(extra: (method: string, params: unknown) => unknown = () => undefined) {
  fixture.request.mockImplementation(async (method: string, params: unknown) => {
    const answer = await extra(method, params);
    if (answer !== undefined) return answer;
    if (method === "chat.history") return history();
    if (method === "chat.send") return { runId: "req-1" };
    if (method === "sessions.list") return { sessions: [] };
    if (method === "sessions.describe") {
      const key = (params as { key?: string } | undefined)?.key;
      return { session: { key } };
    }
    return {};
  });
}
const calls = (method: string) =>
  fixture.request.mock.calls.filter(([name]) => name === method).map(([, params]) => params);
const flush = (ms = 0) => time.adjust(ms);
const final = () =>
  fixture.onEvent({ event: "chat", payload: { sessionKey: "s", runId: "req-1", state: "final" } });

function send(input = "Hi") {
  const events: ChatEvent[] = [];
  const ended = time.run(
    openclaw.sendTurn({ requestId: "req-1", input, sessionId: "s" }, settings, (e) =>
      events.push(e),
    ),
  );
  return { events, ended };
}

function resume() {
  const events: ChatEvent[] = [];
  const ended = time.run(
    openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
  );
  return { events, ended };
}

describe("an OpenClaw connection", () => {
  it("ignores an old socket's late close after a new connection to the same gateway", async () => {
    gateway();
    await time.run(openclaw.checkStatus(settings));
    const stale = fixture.clients[0]!;
    openclaw.reset(settings.url);
    await time.run(openclaw.checkStatus(settings));
    expect(fixture.clients).toHaveLength(2);
    stale.options.onClose();
    await time.run(openclaw.checkStatus(settings));
    expect(fixture.clients).toHaveLength(2);
    expect(fixture.clients[1]!.connected).toBe(true);
  });

  it("detaches a pending resume when the socket closes without a response", async () => {
    gateway((method) => (method === "chat.history" ? new Promise(() => {}) : undefined));
    const { events, ended } = resume();
    await flush();
    expect(calls("chat.history")).toHaveLength(1);
    const signal = fixture.request.mock.calls.find(([method]) => method === "chat.history")?.[2]
      .signal;
    expect(signal.aborted).toBe(false);
    fixture.clients[0]!.options.onClose();
    await ended;
    expect(signal.aborted).toBe(true);
    expect(events).toEqual([{ type: "error", requestId: "req-1", message: "detached" }]);
  });

  it("stops an unfinished handshake immediately and ignores its late answer", async () => {
    gateway();
    fixture.deferHello = true;
    const connecting = time.run(openclaw.checkStatus(settings));
    await flush();
    const stale = fixture.clients[0]!;
    openclaw.shutdown();
    expect(stale.connected).toBe(false);
    stale.options.onHello({});
    await flush();
    expect((await connecting).status).not.toBe("ready");
    expect(fixture.request).not.toHaveBeenCalled();
    expect(time.pending()).toBe(0);
  });

  it("announces a delivery once and resumes watching if the connection drops during catch-up", async () => {
    const started = vi.fn();
    const read = vi.fn();
    const now = time.clock.currentTimeMillisUnsafe();
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history")
        return {
          sessionId: "t",
          messages: [
            {
              role: "assistant",
              model: "automation-result",
              content: "Ready",
              __openclaw: { id: "delivery", seq: 2, recordTimestampMs: now },
            },
          ],
        };
      if (method === "agents.list") return new Promise(() => {});
    });
    openclaw.watch!(settings, [{ id: "s", since: now, cursor: "t:1" }], started, read);
    await flush();
    expect(read).not.toHaveBeenCalled();
    openclaw.watch!(settings, [{ id: "s", since: now, cursor: "t:1" }], started, read);
    await flush();
    expect(started).not.toHaveBeenCalled();
    const subscriptions = calls("sessions.subscribe").length;
    fixture.clients[0]!.options.onClose();
    await flush(2_000);
    expect(started).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ requestId: "run:delivery:delivery" }),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith("s", "t:2");
    expect(started).toHaveBeenCalledBefore(read);
    expect(calls("sessions.subscribe")).toHaveLength(subscriptions + 1);
  });

  describe("a chat an agent opened, which no pointer told of", () => {
    const OPENED = "agent:pine:otter-mail:opened";
    const at = Date.parse("2026-11-09T09:59:00Z");
    const row = (extra: object = {}) => ({
      key: OPENED,
      createdVia: "channel",
      createdAt: at,
      lastActivityAt: at,
      ...extra,
    });
    const opening = {
      role: "assistant",
      model: "automation-result",
      content: "\n**Harbor factory**: two jobs\nI'll check them against the new rules.",
      __openclaw: { id: "opening", seq: 1, recordTimestampMs: at },
    };
    let sessions: object[];
    const started = vi.fn();
    const watch = async () => {
      gateway((method) => {
        if (method === "sessions.list") return { sessions };
        if (method === "chat.history") return { sessionId: "t", messages: [opening] };
        if (method === "agents.list") return { agents: [{ id: "pine", name: "Pine" }] };
      });
      openclaw.watch!(settings, [], started);
      await flush();
    };
    beforeEach(() => {
      started.mockReset();
      sessions = [row()];
    });

    it("comes in on the next connection", async () => {
      sessions = [];
      await watch();
      fixture.clients[0]!.options.onClose();
      sessions = [row()];
      await flush(2_000);
      expect(started).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: OPENED,
          requestId: "run:delivery:opening",
          chat: { title: "Harbor factory: two jobs" },
        }),
      );
    });

    it("comes in while connected, once", async () => {
      sessions = [];
      await watch();
      sessions = [row()];
      const changed = () =>
        fixture.onEvent({ event: "sessions.changed", payload: { sessionKey: OPENED } });
      changed();
      await flush(2_000);
      expect(started).toHaveBeenCalledOnce();
      changed();
      await flush(2_000);
      expect(started).toHaveBeenCalledOnce();
      expect(calls("chat.history")).toHaveLength(1);
    });

    it.each([
      ["you started", { createdActor: { type: "human", id: "owner" } }],
      ["archived on the gateway", { archived: true }],
      ["from days ago", { createdAt: at - 3 * 86_400_000 }],
      ["of another kind", { key: "agent:pine:dashboard:x" }],
    ])("isn't one %s", async (_name, extra) => {
      sessions = [row(extra)];
      await watch();
      expect(calls("sessions.list")).toHaveLength(1);
      expect(started).not.toHaveBeenCalled();
    });

    it("stays deleted, until the agent sends something there", async () => {
      agent.deleted.add(OPENED);
      await watch();
      expect(started).not.toHaveBeenCalled();
      openclaw.delivered!(settings, OPENED, "message");
      await flush();
      expect(started).toHaveBeenCalledOnce();
    });
  });

  it("cancels a pending delivery lookup, reconnect and heartbeat on shutdown", async () => {
    gateway();
    openclaw.watch!(settings, [{ id: "s", since: 0 }], () => {});
    await flush();
    openclaw.delivered!(settings, "agent:main:otter-mail:late", "message");
    fixture.clients[0]!.options.onClose();
    openclaw.shutdown();
    await flush();
    expect(time.pending()).toBe(0);
    await flush(65_000);
    expect(fixture.clients).toHaveLength(1);
  });

  it("drops a socket that misses two ticks, and a running turn picks up on a new one", async () => {
    fixture.hello = { policy: { tickIntervalMs: 1_000 } };
    history = () => running;
    gateway();
    resume();
    await flush();
    expect(fixture.clients).toHaveLength(1);
    await flush(1_500);
    fixture.clients[0].options.onActivity();
    await flush(2_000);
    expect(fixture.clients[0].connected).toBe(true);
    await flush(1_000);
    expect(fixture.clients[0].connected).toBe(false);
    await flush(1_000);
    expect(fixture.clients).toHaveLength(2);
  });

  it("drops a socket that went quiet while the Mac slept, at once on waking", async () => {
    fixture.hello = { policy: { tickIntervalMs: 30_000 } };
    history = () => running;
    gateway();
    resume();
    await flush();
    // Asleep, the clock moves on but no timer runs.
    vi.spyOn(time.clock, "currentTimeMillisUnsafe").mockReturnValue(
      time.clock.currentTimeMillisUnsafe() + 10 * 60_000,
    );
    fixture.wake();
    await flush();
    expect(fixture.clients[0].connected).toBe(false);
    await flush(1_000);
    expect(fixture.clients).toHaveLength(2);
    expect(fixture.clients[1].connected).toBe(true);
  });

  it("keeps a socket that heard the gateway lately on waking", async () => {
    fixture.hello = { policy: { tickIntervalMs: 30_000 } };
    history = () => running;
    gateway();
    resume();
    await flush(20_000);
    fixture.clients[0].options.onActivity();
    fixture.wake();
    await flush(1_000);
    expect(fixture.clients).toHaveLength(1);
    expect(fixture.clients[0].connected).toBe(true);
  });

  it("connects again once the gateway has loaded Otter's plugin, and only then", async () => {
    history = () => running;
    gateway();
    resume();
    await flush();
    fixture.hello = { features: { methods: ["otter.chat.send"] } };
    fixture.onEvent({ event: "plugins.changed", payload: { generation: 2 } });
    await flush(1_000);
    expect(fixture.clients).toHaveLength(2);
    expect(fixture.clients[1].connected).toBe(true);
    fixture.onEvent({ event: "plugins.changed", payload: { generation: 3 } });
    await flush(1_000);
    expect(fixture.clients).toHaveLength(2);
    expect(fixture.clients[1].connected).toBe(true);
  });

  it("keeps trying to pick a turn up while the gateway is away", async () => {
    gateway();
    const { events } = resume();
    await flush();
    fixture.fail = { error: new Error("Can't reach the gateway.") };
    fixture.clients[0].options.onClose();
    await flush(200_000);
    expect(fixture.clients.length).toBeGreaterThan(8);
    expect(events.some((e) => e.type === "error")).toBe(false);

    agent.stored.delete("token");
    await flush(30_000);
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "error", message: "detached" });
  });

  it("replaces an unreadable device key and reuses the saved identity after restart", async () => {
    agent.stored.set("device-key", '{"kty":"OKP"}');
    const { deviceId } = await fixture.loadIdentity();
    expect(deviceId).toHaveLength(64);
    openclaw.shutdown();
    openclaw = time.sync(Effect.sync(() => createOpenClaw(agent)));
    expect((await fixture.loadIdentity()).deviceId).toBe(deviceId);
  });

  it("ignores damaged device tokens and accepts newer records with unreadable scopes", async () => {
    gateway();
    agent.stored.delete("token");
    for (const raw of ["{", '{"token":42}']) {
      agent.stored.set("device-token", raw);
      expect((await time.run(openclaw.checkStatus(settings))).status).toBe("warning");
    }
    expect(fixture.clients).toHaveLength(0);
    agent.stored.set(
      "device-token",
      JSON.stringify({ token: "paired", scopes: [null], future: true }),
    );
    expect((await time.run(openclaw.checkStatus(settings))).status).toBe("ready");
  });

  it("checks the agent again once the gateway is back after a check that couldn't reach it", async () => {
    gateway();
    openclaw.watch!(settings, [{ id: "s", since: 0 }], () => {});
    await flush();
    expect(await time.run(openclaw.checkStatus(settings))).toMatchObject({
      status: "ready",
    });

    // Back from the background before the network is.
    fixture.fail = { error: new Error("Can't reach the gateway.") };
    fixture.clients[0].options.onClose();
    expect(await time.run(openclaw.checkStatus(settings))).toMatchObject({
      status: "error",
    });
    expect(agent.recheck).not.toHaveBeenCalled();

    fixture.fail = null;
    await flush(5_000);
    expect(fixture.clients.at(-1)!.connected).toBe(true);
    expect(agent.recheck).toHaveBeenCalledTimes(1);
    expect(await time.run(openclaw.checkStatus(settings))).toMatchObject({
      status: "ready",
    });
    fixture.clients.at(-1)!.options.onClose();
    await flush(5_000);
    expect(agent.recheck).toHaveBeenCalledTimes(1);
  });

  it("forgets a pairing request once connecting fails for another reason", async () => {
    const failure = (code: string) =>
      Object.assign(new Error(code), { details: { code, requestId: "pair-1" } });
    fixture.fail = { failure: failure("PAIRING_REQUIRED") };
    await time.run(openclaw.checkStatus(settings));
    expect(await pairingRequest()).toBe("pair-1");
    fixture.fail = { failure: failure("AUTH_TOKEN_MISMATCH") };
    await time.run(openclaw.checkStatus(settings));
    expect(await pairingRequest()).toBeNull();

    fixture.fail = { failure: failure("PAIRING_REQUIRED") };
    await time.run(openclaw.checkStatus(settings));
    fixture.fail = { error: new Error("Can't reach the gateway.") };
    await time.run(openclaw.checkStatus(settings));
    expect(await pairingRequest()).toBeNull();
  });

  it("says what the gateway answered when it's reached but refuses", async () => {
    gateway((method) => {
      if (method === "agents.list")
        throw new GatewayProtocolRequestError({ message: "gateway restarting" });
    });
    expect(await time.run(openclaw.checkStatus(settings))).toMatchObject({
      status: "error",
      message: "The gateway answered: gateway restarting",
    });
  });

  it("detaches running turns on a reset, and watches the new gateway", async () => {
    gateway();
    openclaw.watch!(settings, [{ id: "s", since: 0 }], () => {});
    const { events, ended } = send();
    await flush();
    expect(fixture.urls).toEqual(["wss://gateway.test"]);
    openclaw.reset("wss://new.test");
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "error", message: "detached" });
    await flush(1_000);
    expect(fixture.urls).toEqual(["wss://gateway.test", "wss://new.test"]);
  });

  it("starts a new chat on the agent chosen, or on the next one that's on", async () => {
    gateway((method) =>
      method === "agents.list"
        ? { defaultId: "main", agents: [{ id: "main" }, { id: "research" }] }
        : undefined,
    );
    const startsOn = async (model: string, disabledAgents: string[]) => {
      const events: ChatEvent[] = [];
      void time.run(
        openclaw.sendTurn(
          { requestId: "req-new", input: "Hi" },
          { ...settings, model, disabledAgents },
          (e) => events.push(e),
        ),
      );
      await flush();
      const session = events.find((e) => e.type === "session");
      return session?.type === "session" ? session.sessionId.split(":")[1] : null;
    };
    expect(await startsOn("research", [])).toBe("research");
    expect(await startsOn("research", ["research"])).toBe("main");
    expect(await startsOn("", ["main"])).toBe("research");
  });

  it("resets only this agent's gateway and turns", async () => {
    gateway();
    const theirs = testAgent({ token: "their-token" }, "openclaw-2");
    const other = createOpenClaw(theirs);
    const { events } = send();
    const otherEvents: ChatEvent[] = [];
    void time.run(
      other.sendTurn(
        { requestId: "req-2", input: "Hi", sessionId: "s" },
        { url: "wss://other.test" } as OpenClawSettings,
        (e) => otherEvents.push(e),
      ),
    );
    await flush();
    expect(fixture.urls).toEqual(["wss://gateway.test", "wss://other.test"]);

    openclaw.reset("wss://new.test");
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "error", message: "detached" });
    expect(otherEvents.some((e) => e.type === "error")).toBe(false);
    expect(Object.fromEntries(theirs.stored)).toEqual({ token: "their-token" });
    other.shutdown();
  });
});

describe("an OpenClaw turn whose connection drops", () => {
  it("doesn't send again when the gateway has the message", async () => {
    let first = true;
    history = () => running;
    gateway((method) => {
      if (method === "chat.send" && first) {
        first = false;
        throw new Error("gateway client stopped");
      }
    });
    const { events, ended } = send();
    await flush(1_000);
    final();
    await ended;
    expect(calls("chat.send")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("sends again under the same key when the gateway doesn't have it", async () => {
    let first = true;
    history = () => missing;
    gateway((method) => {
      if (method === "chat.send" && first) {
        first = false;
        fixture.clients[0].options.onClose();
        throw new Error("gateway closed (1006): ");
      }
    });
    const { events, ended } = send();
    await flush(5_000);
    expect(events.some((e) => e.type === "done")).toBe(false);
    final();
    await ended;
    expect(calls("chat.send")).toEqual([
      expect.objectContaining({ idempotencyKey: "req-1" }),
      expect.objectContaining({ idempotencyKey: "req-1" }),
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it.each(["AUTH_TOKEN_MISMATCH", "RATE_LIMITED", "NOT_FOUND"])(
    "never retries a message the gateway rejected with %s",
    async (code) => {
      gateway((method) => {
        if (method === "chat.send")
          throw new GatewayProtocolRequestError({ message: "Rejected", code });
      });
      const { events, ended } = send();
      await flush();
      await ended;
      expect(calls("chat.send")).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ type: "error", message: "agent_error: Rejected" });
    },
  );

  it("fails when the gateway refuses the message", async () => {
    gateway((method) => {
      if (method === "chat.send") throw new GatewayProtocolRequestError({ message: "too busy" });
    });
    const { events, ended } = send();
    await flush();
    await ended;
    expect(calls("chat.send")).toHaveLength(1);
    expect(events.at(-1)).toEqual({
      requestId: "req-1",
      type: "error",
      message: "agent_error: too busy",
    });
  });

  it("says a run the gateway can't start without its provider's sign-in is theirs to set up", async () => {
    gateway();
    const { events, ended } = send();
    await flush();
    const fail = (errorMessage: string) =>
      fixture.onEvent({
        event: "chat",
        payload: { sessionKey: "s", runId: "req-1", state: "error", errorMessage },
      });
    fail('Auth profile "openai:setup-1" is not configured for openai.');
    await ended;
    expect(events.at(-1)).toEqual({
      requestId: "req-1",
      type: "error",
      message: 'refused: Auth profile "openai:setup-1" is not configured for openai.',
    });

    const next = send();
    await flush();
    fail("Provider returned 500");
    await next.ended;
    expect(next.events.at(-1)).toMatchObject({ message: "agent_error: Provider returned 500" });
  });

  it("doesn't send files too large for the gateway", async () => {
    gateway();
    const { events, ended } = send("x".repeat(24 * 1024 * 1024));
    await ended;
    expect(calls("chat.send")).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({ type: "error", message: expect.stringMatching(/too large/) }),
    ]);
  });

  it("asks again to stop on the next connection", async () => {
    let first = true;
    gateway((method) => {
      if (method === "chat.abort" && first) {
        first = false;
        throw new Error("gateway client stopped");
      }
    });
    send();
    await flush();
    openclaw.cancel("req-1");
    await flush(1_000);
    expect(calls("chat.abort")).toHaveLength(2);
  });

  it("keeps asking to stop until the gateway is back, and shows it stopped at once", async () => {
    let failures = 3;
    gateway((method) => {
      if (method === "chat.abort" && failures-- > 0) throw new Error("gateway client stopped");
    });
    const { events } = send();
    await flush();
    openclaw.cancel("req-1");
    await flush();
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "error", message: "cancelled" });
    await flush(1_000 + 2_000 + 5_000);
    expect(calls("chat.abort")).toHaveLength(4);
  });

  it("keeps trying to send while the gateway is away", async () => {
    let first = true;
    history = () => missing;
    gateway((method) => {
      if (method === "chat.send" && first) {
        first = false;
        fixture.fail = { error: new Error("Can't reach the gateway.") };
        fixture.clients[0].options.onClose();
        throw new Error("gateway closed (1006): ");
      }
    });
    const { events, ended } = send();
    await flush(20_000);
    expect(events.some((e) => e.type === "error" || e.type === "done")).toBe(false);
    fixture.fail = null;
    await flush(30_000);
    expect(calls("chat.send")).toHaveLength(2);
    final();
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("doesn't send again for a turn that ended while it looked", async () => {
    let first = true;
    history = () => {
      openclaw.reset("wss://gateway.test");
      return missing;
    };
    gateway((method) => {
      if (method === "chat.send" && first) {
        first = false;
        throw new Error("gateway closed (1006): ");
      }
    });
    const { ended } = send();
    await flush(2_000);
    await ended;
    expect(calls("chat.send")).toHaveLength(1);
  });

  it("stops asking to stop once the connection is reset for a new gateway", async () => {
    gateway((method) => {
      if (method === "chat.abort") {
        openclaw.reset("wss://new.test");
        throw new Error("gateway client stopped");
      }
    });
    send();
    await flush();
    openclaw.cancel("req-1");
    await flush(10_000);
    expect(calls("chat.abort")).toHaveLength(1);
  });

  it("picks the turn up when the socket drops while it subscribes", async () => {
    let first = true;
    gateway((method) => {
      if (method === "sessions.messages.subscribe" && first) {
        first = false;
        fixture.clients[0].connected = false;
        fixture.clients[0].options.onClose();
        throw new Error("gateway closed (1006): ");
      }
      if (method === "exec.approval.list") return [];
    });
    send();
    await flush(2_000);
    expect(fixture.clients).toHaveLength(2);
  });
});

describe("an OpenClaw turn that ends while the connection is down", () => {
  const link = "Done, see [the report](https://example.com/report).";
  const answered = (text?: string) => [
    sent,
    ...(text === undefined
      ? []
      : [{ role: "assistant", content: text, __openclaw: { runId: "req-1" } }]),
  ];

  async function endWhileAway(back: (cursor?: string) => object) {
    history = () => running;
    let away = false;
    gateway((method, params) =>
      away && method === "chat.history"
        ? { sessionInfo: { activeRunIds: [] }, ...back((params as { cursor?: string }).cursor) }
        : undefined,
    );
    const { events, ended } = send();
    await flush();
    away = true;
    fixture.clients[0].connected = false;
    fixture.clients[0].options.onClose();
    await flush(2_000);
    await ended;
    return events;
  }

  it("shows the reply once, though the run's tools pushed its message off the first page", async () => {
    const events = await endWhileAway((cursor) =>
      cursor ? { messages: [sent] } : { messages: answered(link).slice(1), olderCursor: "older-1" },
    );
    expect(events).toEqual([
      { requestId: "req-1", type: "transcript", messages: [{ role: "assistant", text: link }] },
      { requestId: "req-1", type: "done", responseId: null },
    ]);
  });

  it("says so when the history no longer has the turn", async () => {
    const events = await endWhileAway(() => ({ messages: [] }));
    expect(events).toEqual([
      { requestId: "req-1", type: "error", message: expect.stringMatching(/^agent_error: /) },
    ]);
  });

  it("ends without a word when a run of the agent's own left nothing in the history", async () => {
    history = () => ({ messages: [], sessionInfo: { activeRunIds: ["wake-1"] } });
    gateway();
    const events: ChatEvent[] = [];
    const ended = time.run(
      openclaw.resume!({ requestId: "run:wake-1", sessionId: "s" }, settings, (e) =>
        events.push(e),
      ),
    );
    await flush();
    history = () => missing;
    fixture.clients[0].connected = false;
    fixture.clients[0].options.onClose();
    await flush(2_000);
    await ended;
    expect(events).toEqual([{ requestId: "run:wake-1", type: "done", responseId: null }]);
  });

  it("ends without a word when the agent chose to say nothing", async () => {
    const events = await endWhileAway(() => ({ messages: answered() }));
    expect(events).toEqual([
      { requestId: "req-1", type: "transcript", messages: [] },
      { requestId: "req-1", type: "done", responseId: null },
    ]);
  });
});

describe("an OpenClaw turn whose message isn't in the history read", () => {
  it("keeps what streamed when it ends", async () => {
    history = () => missing;
    gateway();
    const { events, ended } = send();
    await flush();
    fixture.onEvent({
      event: "agent",
      payload: {
        sessionKey: "s",
        runId: "req-1",
        stream: "tool",
        data: { phase: "start", name: "exec", toolCallId: "c-1", args: { command: "make" } },
      },
    });
    final();
    await ended;
    expect(events.some((e) => e.type === "transcript")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done" });
  });

  it("keeps what streamed when the panel picks it up again", async () => {
    history = () => missing;
    gateway();
    const { events, ended } = send();
    await flush();
    await time.run(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    expect(events.some((e) => e.type === "transcript")).toBe(false);
    final();
    await ended;
  });
});

describe("an OpenClaw chat's browser", () => {
  it("shows no browser for a gateway that isn't connected, and still reports failures", async () => {
    await expect(
      time.run(
        createOpenClaw(testAgent({})).browserView!({ url: "" } as OpenClawSettings, "s", {
          width: 320,
          height: 320,
        }),
      ),
    ).resolves.toBeNull();
    gateway((method) => {
      if (method === "chat.history") throw new Error("Can't reach the gateway.");
    });
    await expect(
      time.run(openclaw.browserView!(settings, "s", { width: 320, height: 320 })),
    ).rejects.toThrow("Can't reach the gateway.");
  });

  it("reports an unsupported status for a node-only browser target without probing another session's tab", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "node-tab",
                  profile: "chrome",
                  target: "node",
                  url: "https://desktop.example",
                },
              },
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not request screencast on an unrelated gateway tab");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://desktop.example",
      unsupported: expect.stringMatching(/connected device/i),
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("reports an unsupported status when the browser tool call targeted a node before its result arrived", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "mcp__openclaw__browser",
                  arguments: {
                    action: "open",
                    target: "node",
                    targetUrl: "https://node.example",
                  },
                },
              ],
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not request screencast on an unrelated gateway tab");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://node.example",
      unsupported: expect.stringMatching(/connected device/i),
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("switches to the session's gateway tab when a newer host target follows an older node target", async () => {
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "node-tab",
                  profile: "chrome",
                  target: "node",
                  url: "https://node.example",
                },
              },
            },
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "host-tab",
                  profile: "openclaw",
                  target: "host",
                  url: "https://host.example",
                },
              },
            },
          ],
        };
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/abc", targetId: "host-tab", url: "https://host.example" };
      }
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      targetId: "host-tab",
      url: "wss://gateway.test/screencast/abc",
      page: "https://host.example",
      profile: "openclaw",
    });
    expect(browserCalls).toEqual([
      {
        method: "POST",
        path: "/screencast",
        target: "host",
        query: { profile: "openclaw" },
        body: { targetId: "host-tab", maxWidth: 1280, maxHeight: 800, quality: 70 },
      },
    ]);
  });

  it("reports unsupported when the session's latest browser target switched from host to node", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "host-tab",
                  profile: "openclaw",
                  target: "host",
                  url: "https://host.example",
                },
              },
            },
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "node-tab",
                  profile: "chrome",
                  target: "node",
                  url: "https://node.example",
                },
              },
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not request screencast when latest target is a node browser");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://node.example",
      unsupported: expect.stringMatching(/connected device/i),
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("does not attach session A to session B's open gateway tab while session A's first browser call is in flight", async () => {
    const requests: string[] = [];
    gateway((method, params) => {
      requests.push(method);
      if (method === "chat.history") {
        const key = (params as { sessionKey?: string } | undefined)?.sessionKey;
        if (key === "session-b") {
          return {
            messages: [
              {
                role: "toolResult",
                toolName: "browser",
                details: {
                  browserTab: {
                    targetId: "session-b-tab",
                    profile: "openclaw",
                    target: "host",
                    url: "https://private-b.example",
                  },
                },
              },
            ],
          };
        }
        return {
          messages: [
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "browser",
                  arguments: {
                    action: "open",
                    target: "host",
                    targetUrl: "https://session-a.example",
                  },
                },
              ],
            },
          ],
        };
      }
      if (method === "browser.request")
        return {
          wsPath: "/screencast/session-b",
          targetId: "session-b-tab",
          url: "https://private-b.example",
        };
    });
    const viewA = await time.run(
      openclaw.browserView!(settings, "session-a", { width: 1280, height: 800 }),
    );
    expect(viewA).toEqual({
      url: null,
      page: "https://session-a.example",
      pending: true,
    });
    expect(requests).toEqual(["chat.history"]);

    const viewB = await time.run(
      openclaw.browserView!(settings, "session-b", { width: 1280, height: 800 }),
    );
    expect(viewB).toEqual({
      targetId: "session-b-tab",
      url: "wss://gateway.test/screencast/session-b",
      page: "https://private-b.example",
      profile: "openclaw",
    });
  });

  it("reports unsupported for a tool_call-wrapped node browser call instead of falling through", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "tool_call",
                  arguments: {
                    id: "browser",
                    args: {
                      action: "open",
                      target: "node",
                      targetUrl: "https://wrapped-node.example",
                    },
                  },
                },
              ],
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not fall through to targetless screencast");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://wrapped-node.example",
      unsupported: expect.stringMatching(/connected device/i),
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("does not report an older node URL as unsupported once a newer host browser call is in flight", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "node-tab",
                  profile: "chrome",
                  target: "node",
                  url: "https://old-node.example",
                },
              },
            },
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "browser",
                  arguments: {
                    action: "open",
                    target: "host",
                    targetUrl: "https://new-host.example",
                  },
                },
              ],
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not request targetless screencast while host call is in flight");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://new-host.example",
      pending: true,
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("treats a browser call with a non-empty node argument and omitted target as node-targeted", async () => {
    const requests: string[] = [];
    gateway((method) => {
      requests.push(method);
      if (method === "chat.history")
        return {
          messages: [
            {
              role: "toolResult",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "older-host-tab",
                  profile: "openclaw",
                  target: "host",
                  url: "https://older-host.example",
                },
              },
            },
            {
              role: "assistant",
              content: [
                {
                  type: "toolCall",
                  name: "browser",
                  arguments: {
                    action: "open",
                    node: "mac-studio",
                    targetUrl: "https://mac-studio.example",
                  },
                },
              ],
            },
          ],
        };
      if (method === "browser.request")
        throw new Error("should not attach to older host tab when node call is in flight");
    });
    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({
      url: null,
      page: "https://mac-studio.example",
      unsupported: expect.stringMatching(/connected device/i),
    });
    expect(requests).toEqual(["chat.history"]);
  });

  it("does not attach a forked session to its parent's inherited live tab until the fork opens its own", async () => {
    const parentMessages = [
      {
        role: "user",
        content: "Check dashboard",
        __openclaw: { id: "e1", recordTimestampMs: 1_000 },
      },
      {
        role: "toolResult",
        toolCallId: "call-parent",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "parent-tab",
            profile: "openclaw",
            target: "host",
            url: "https://parent.example",
          },
        },
        __openclaw: { id: "e2", recordTimestampMs: 1_100 },
      },
    ];
    let forkMessages: Record<string, unknown>[] = [...parentMessages];
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") {
        const key = (params as { sessionKey?: string } | undefined)?.sessionKey;
        if (key === "parent-session") return { messages: parentMessages };
        if (key === "fork-session") return { messages: forkMessages };
      }
      if (method === "sessions.describe") {
        const key = (params as { key?: string } | undefined)?.key;
        if (key === "fork-session") {
          return {
            session: {
              key: "fork-session",
              forkedFromParent: true,
              parentSessionKey: "parent-session",
              forkSource: { sessionKey: "parent-session", sessionId: "p-uuid", entryId: "e-cut" },
              createdAt: 2_000,
            },
          };
        }
        return { session: { key } };
      }
      if (method === "browser.request") {
        browserCalls.push(params);
        const body = (params as { body?: { targetId?: string } }).body;
        return {
          wsPath: `/screencast/${body?.targetId}`,
          targetId: body?.targetId,
          url: body?.targetId === "fork-tab" ? "https://fork.example" : "https://parent.example",
        };
      }
    });

    // 1. Right after forking, the fork only has inherited parent history -> must NOT attach to parent-tab.
    const beforeForkBrowses = await time.run(
      openclaw.browserView!(settings, "fork-session", {
        width: 1280,
        height: 800,
      }),
    );
    expect(beforeForkBrowses).toBeNull();
    expect(browserCalls).toEqual([]);

    // 2. While the fork's first own host browser call is in flight -> pending, still NOT parent-tab.
    forkMessages = [
      ...parentMessages,
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-fork",
            name: "browser",
            arguments: { action: "open", target: "host", targetUrl: "https://fork.example" },
          },
        ],
        __openclaw: { id: "e3", recordTimestampMs: 2_500 },
      },
    ];
    const whileForkLaunching = await time.run(
      openclaw.browserView!(settings, "fork-session", {
        width: 1280,
        height: 800,
      }),
    );
    expect(whileForkLaunching).toEqual({
      url: null,
      page: "https://fork.example",
      pending: true,
    });
    expect(browserCalls).toEqual([]);

    // 3. Once the fork records its own browserTab result -> attaches to fork-tab with target: "host".
    forkMessages = [
      ...forkMessages,
      {
        role: "toolResult",
        toolCallId: "call-fork",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "fork-tab",
            profile: "openclaw",
            target: "host",
            url: "https://fork.example",
          },
        },
        __openclaw: { id: "e4", recordTimestampMs: 2_600 },
      },
    ];
    const afterForkBrowses = await time.run(
      openclaw.browserView!(settings, "fork-session", {
        width: 1280,
        height: 800,
      }),
    );
    expect(afterForkBrowses).toEqual({
      targetId: "fork-tab",
      url: "wss://gateway.test/screencast/fork-tab",
      page: "https://fork.example",
      profile: "openclaw",
    });
    expect(browserCalls).toEqual([
      {
        method: "POST",
        path: "/screencast",
        target: "host",
        query: { profile: "openclaw" },
        body: { targetId: "fork-tab", maxWidth: 1280, maxHeight: 800, quality: 70 },
      },
    ]);
  });

  it("fails closed when a fork's parent history window has advanced past the copied browser result", async () => {
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") {
        const key = (params as { sessionKey?: string } | undefined)?.sessionKey;
        if (key === "fork-session") {
          return {
            messages: [
              { role: "user", content: "Old parent prompt", __openclaw: { id: "e1" } },
              {
                role: "toolResult",
                toolCallId: "call-parent",
                toolName: "browser",
                details: {
                  browserTab: {
                    targetId: "parent-tab",
                    profile: "openclaw",
                    target: "host",
                    url: "https://parent.example",
                  },
                },
                __openclaw: { id: "e2" },
              },
            ],
          };
        }
        if (key === "parent-session") {
          return {
            messages: [
              { role: "user", content: "Much later turn", __openclaw: { id: "e201" } },
              { role: "assistant", content: "Done", __openclaw: { id: "e202" } },
            ],
          };
        }
      }
      if (method === "sessions.describe") {
        return {
          session: {
            key: "fork-session",
            forkedFromParent: true,
            parentSessionKey: "parent-session",
          },
        };
      }
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/parent", targetId: "parent-tab" };
      }
    });

    const view = await time.run(
      openclaw.browserView!(settings, "fork-session", {
        width: 1280,
        height: 800,
      }),
    );
    expect(view).toBeNull();
    expect(browserCalls).toEqual([]);
  });

  it("fails closed as pending when chat.history lacks lineage and sessions.describe fails", async () => {
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") {
        return {
          messages: [
            {
              role: "toolResult",
              toolCallId: "call-1",
              toolName: "browser",
              details: {
                browserTab: {
                  targetId: "maybe-parent-tab",
                  profile: "openclaw",
                  target: "host",
                  url: "https://maybe-parent.example",
                },
              },
            },
          ],
        };
      }
      if (method === "sessions.describe") {
        throw new Error("gateway busy");
      }
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/maybe-parent", targetId: "maybe-parent-tab" };
      }
    });

    const view = await time.run(openclaw.browserView!(settings, "s", { width: 1280, height: 800 }));
    expect(view).toEqual({ url: null, pending: true });
    expect(browserCalls).toEqual([]);
  });

  it("returns pending when probing except tab A while an in-flight tab-changing call for tab B has no result yet", async () => {
    const messages: Record<string, unknown>[] = [
      {
        role: "toolResult",
        toolCallId: "call-a",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "tab-a",
            profile: "openclaw",
            target: "host",
            url: "https://a.example",
          },
        },
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-b",
            name: "browser",
            arguments: { action: "open", target: "host", targetUrl: "https://b.example" },
          },
        ],
      },
    ];
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") return { messages };
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/tab-b", targetId: "tab-b", url: "https://b.example" };
      }
    });

    const pendingView = await time.run(
      openclaw.browserView!(settings, "s", {
        width: 320,
        height: 320,
        except: "tab-a",
      }),
    );
    expect(pendingView).toEqual({ url: null, page: "https://b.example", pending: true });
    expect(browserCalls).toEqual([]);

    // Once tab B's result lands in history, probing with except: "tab-a" returns tab B.
    messages.push({
      role: "toolResult",
      toolCallId: "call-b",
      toolName: "browser",
      details: {
        browserTab: {
          targetId: "tab-b",
          profile: "openclaw",
          target: "host",
          url: "https://b.example",
        },
      },
    });
    const switchedView = await time.run(
      openclaw.browserView!(settings, "s", {
        width: 320,
        height: 320,
        except: "tab-a",
      }),
    );
    expect(switchedView).toEqual({
      targetId: "tab-b",
      url: "wss://gateway.test/screencast/tab-b",
      page: "https://b.example",
      profile: "openclaw",
    });
  });

  it("fails closed when fork and advanced parent windows only share an untagged repeated prompt (S18)", async () => {
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") {
        const key = (params as { sessionKey?: string } | undefined)?.sessionKey;
        if (key === "fork-session") {
          return {
            messages: [
              { role: "user", content: "Continue" },
              {
                role: "toolResult",
                toolCallId: "call-parent",
                toolName: "browser",
                details: {
                  browserTab: {
                    targetId: "parent-tab",
                    profile: "openclaw",
                    target: "host",
                    url: "https://parent.example",
                  },
                },
                __openclaw: { id: "e2" },
              },
            ],
          };
        }
        if (key === "parent-session") {
          return {
            messages: [
              { role: "user", content: "Continue" },
              { role: "assistant", content: "Much later parent reply", __openclaw: { id: "e302" } },
            ],
          };
        }
      }
      if (method === "sessions.describe") {
        return {
          session: {
            key: "fork-session",
            forkedFromParent: true,
            parentSessionKey: "parent-session",
          },
        };
      }
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/parent", targetId: "parent-tab" };
      }
    });

    const view = await time.run(
      openclaw.browserView!(settings, "fork-session", {
        width: 1280,
        height: 800,
      }),
    );
    expect(view).toBeNull();
    expect(browserCalls).toEqual([]);
  });

  it("fails closed as pending when chat.history lacks lineage and sessions.describe returns null or missing session (S18)", async () => {
    for (const describeResponse of [{ session: null }, {}]) {
      const browserCalls: unknown[] = [];
      gateway((method, params) => {
        if (method === "chat.history") {
          return {
            messages: [
              {
                role: "toolResult",
                toolCallId: "call-1",
                toolName: "browser",
                details: {
                  browserTab: {
                    targetId: "maybe-parent-tab",
                    profile: "openclaw",
                    target: "host",
                    url: "https://maybe-parent.example",
                  },
                },
              },
            ],
          };
        }
        if (method === "sessions.describe") return describeResponse;
        if (method === "browser.request") {
          browserCalls.push(params);
          return { wsPath: "/screencast/maybe-parent", targetId: "maybe-parent-tab" };
        }
      });

      const view = await time.run(
        openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
      );
      expect(view).toEqual({ url: null, pending: true });
      expect(browserCalls).toEqual([]);
    }
  });

  it("keeps sibling open(B) pending when snapshot(A) resolves first in the same assistant batch (S19)", async () => {
    const messages: Record<string, unknown>[] = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-snap-a",
            name: "browser",
            arguments: { action: "snapshot", target: "host", targetId: "tab-a" },
          },
          {
            type: "toolCall",
            id: "call-open-b",
            name: "browser",
            arguments: { action: "open", target: "host", targetUrl: "https://b.example" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "call-snap-a",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "tab-a",
            profile: "openclaw",
            target: "host",
            url: "https://a.example",
          },
        },
      },
    ];
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") return { messages };
      if (method === "browser.request") {
        browserCalls.push(params);
        return { wsPath: "/screencast/tab-b", targetId: "tab-b", url: "https://b.example" };
      }
    });

    const pendingView = await time.run(
      openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
    );
    expect(pendingView).toEqual({ url: null, page: "https://b.example", pending: true });
    expect(browserCalls).toEqual([]);

    messages.push({
      role: "toolResult",
      toolCallId: "call-open-b",
      toolName: "browser",
      details: {
        browserTab: {
          targetId: "tab-b",
          profile: "openclaw",
          target: "host",
          url: "https://b.example",
        },
      },
    });
    const liveView = await time.run(
      openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
    );
    expect(liveView).toEqual({
      targetId: "tab-b",
      url: "wss://gateway.test/screencast/tab-b",
      page: "https://b.example",
      profile: "openclaw",
    });
  });

  it("skips closed tabs and falls back to earlier open tabs or null when all are closed (S20)", async () => {
    const messages: Record<string, unknown>[] = [
      {
        role: "toolResult",
        toolCallId: "call-a",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "tab-a",
            profile: "openclaw",
            target: "host",
            url: "https://a.example",
          },
        },
      },
      {
        role: "toolResult",
        toolCallId: "call-b",
        toolName: "browser",
        details: {
          browserTab: {
            targetId: "tab-b",
            profile: "openclaw",
            target: "host",
            url: "https://b.example",
          },
        },
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-close-b",
            name: "browser",
            arguments: { action: "close", target: "host" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "call-close-b",
        toolName: "browser",
        details: {},
      },
    ];
    const browserCalls: unknown[] = [];
    gateway((method, params) => {
      if (method === "chat.history") return { messages };
      if (method === "browser.request") {
        browserCalls.push(params);
        const targetId = (params as { body?: { targetId?: string } }).body?.targetId;
        return { wsPath: `/screencast/${targetId}`, targetId, url: `https://${targetId}.example` };
      }
    });

    const fallbackView = await time.run(
      openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
    );
    expect(fallbackView).toEqual({
      targetId: "tab-a",
      url: "wss://gateway.test/screencast/tab-a",
      page: "https://tab-a.example",
      profile: "openclaw",
    });
    expect(browserCalls).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({ targetId: "tab-a" }),
      }),
    ]);

    messages.push(
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-close-a",
            name: "browser",
            arguments: { action: "close", target: "host", targetId: "tab-a" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "call-close-a",
        toolName: "browser",
        details: {},
      },
    );
    const closedView = await time.run(
      openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
    );
    expect(closedView).toBeNull();
    expect(browserCalls).toHaveLength(1);
  });

  it("returns a terminal unsupported view with reason-specific copy when /screencast rejects with SCREENCAST_UNSUPPORTED (S22/S25)", async () => {
    const cases: Array<{ error: unknown; expected: string }> = [
      {
        error: new GatewayProtocolRequestError({
          message: "Screencast not supported",
          details: { code: "SCREENCAST_UNSUPPORTED", reason: "existing_session" },
        }),
        expected: "Live view isn't available for an existing Chrome session.",
      },
      {
        error: new GatewayProtocolRequestError({
          message: "Screencast not supported",
          details: { code: "SCREENCAST_UNSUPPORTED", reason: "playwright_missing" },
        }),
        expected:
          "Live view isn't available because Playwright isn't installed on this OpenClaw gateway.",
      },
      {
        error: new GatewayProtocolRequestError({
          message: "Unsupported",
          code: "SCREENCAST_UNSUPPORTED",
        }),
        expected: "Live view isn't available for this browser session.",
      },
      {
        error: new Error("SCREENCAST_UNSUPPORTED: existing Chrome session"),
        expected: "Live view isn't available for an existing Chrome session.",
      },
    ];
    for (const { error, expected } of cases) {
      gateway((method) => {
        if (method === "chat.history") {
          return {
            messages: [
              {
                role: "toolResult",
                toolCallId: "call-chrome",
                toolName: "browser",
                details: {
                  browserTab: {
                    targetId: "chrome-tab-1",
                    profile: "chrome-existing",
                    target: "host",
                    url: "https://existing-chrome.example",
                  },
                },
              },
            ],
          };
        }
        if (method === "browser.request") throw error;
      });

      const view = await time.run(
        openclaw.browserView!(settings, "s", { width: 1280, height: 800 }),
      );
      expect(view).toEqual({
        url: null,
        page: "https://existing-chrome.example",
        profile: "chrome-existing",
        unsupported: expected,
      });
    }
  });
});
