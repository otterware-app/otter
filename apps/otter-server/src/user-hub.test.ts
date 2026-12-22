import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { ORIGIN_TTL_MS } from "@otter/contracts/relay";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { PushDevice } from "./push.ts";

const world = vi.hoisted(() => ({
  log: [] as unknown[][],
  devices: [] as { session_id: string; token: string; notification_mode: "inbox" | "all" }[],
  generation: "g1" as string | null,
  ready: true,
  eligible: async (): Promise<boolean> => true,
  send: async (): Promise<unknown> => "sent",
}));
const log = (...entry: unknown[]) => void world.log.push(entry);

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("./agent-sync.ts", () => ({
  oldAccountData: () => [],
  AgentData: class {
    initialize = () => Effect.void;
    importedAccount = () => Effect.succeed(true);
    preference = () => Effect.void;
  },
}));
vi.mock("./push.ts", () => ({
  devices: () =>
    Effect.sync(() => {
      log("devices");
      return world.devices.map((device) => ({ ...device }));
    }),
  agentDevices: () =>
    Effect.sync(() => {
      return [];
    }),
  invalidate: (device: PushDevice) =>
    Effect.sync(() => {
      log("invalidate", device.session_id);
    }),
}));
vi.mock("./apns.ts", async (original) => ({
  newer: (await original<typeof import("./apns.ts")>()).newer,
  configured: () => true,
  send: Effect.fnUntraced(function* (_env: unknown, device: PushDevice, metadata: unknown) {
    log("send", device.session_id, metadata);
    return yield* Effect.promise(() => world.send());
  }),
}));
vi.mock("./notification-connections.ts", () => ({
  NotificationFailure: class extends Error {
    readonly _tag = "NotificationFailure";
    constructor(readonly reauthorize: boolean) {
      super();
    }
  },
  connection: () =>
    Effect.sync(() => {
      log("connection");
      return world.generation ? { generation: world.generation } : null;
    }),
}));
vi.mock("./notification-providers.ts", () => ({
  stillEligible: Effect.fnUntraced(function* (
    _env: unknown,
    _row: unknown,
    message: { messageId: string },
    mode: string,
  ) {
    log("eligible", message.messageId, mode);
    return yield* attempt(() => world.eligible());
  }),
}));

const { NotificationFailure } = await import("./notification-connections.ts");
const { UserHub } = await import("./user-hub.ts");

const NOW = Date.parse("2026-01-10T00:00:00.000Z");
const email = "me@example.com";
const phone = { session_id: "phone", token: "t", notification_mode: "all" as const };
const verified = { provider: "gmail" as const, messageId: "m", inbox: false, generation: "g1" };
const pending = { userId: "u", email, historyId: "200", attempts: 0, due: NOW, verified };
const KEY = `pending:${email}`;
const RECEIPT = `new-sent:phone:${email}`;

let kept: Map<string, unknown>;
let alarmAt: number | null;
let hub: InstanceType<typeof UserHub>;

beforeEach(() => {
  vi.stubGlobal("WebSocketRequestResponsePair", vi.fn());
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  Object.assign(world, {
    log: [],
    devices: [phone],
    generation: "g1",
    ready: true,
    eligible: async () => true,
    send: async () => "sent",
  });
  kept = new Map();
  alarmAt = null;
  const storage = {
    get: async (key: string) => structuredClone(kept.get(key)),
    put: async (key: string | object, value?: unknown) => {
      const entries = typeof key === "string" ? [[key, value] as const] : Object.entries(key);
      for (const [name, entry] of entries) kept.set(name, structuredClone(entry));
    },
    delete: async (keys: string | string[]) =>
      void [keys].flat().forEach((key) => kept.delete(key)),
    list: async ({ prefix }: { prefix: string }) =>
      new Map([...kept].filter(([key]) => key.startsWith(prefix))),
    transaction: async (run: (storage: unknown) => unknown) => run(storage),
    getAlarm: async () => alarmAt,
    setAlarm: async (at: number) => void (alarmAt = at),
  };
  const statement = {
    bind: (...values: unknown[]) => {
      log("grant", ...values);
      return statement;
    },
    all: async () => ({ results: world.ready ? [{}] : [] }),
  };
  hub = new UserHub(
    {
      storage,
      setWebSocketAutoResponse: () => {},
    } as never,
    { DB: { prepare: () => statement } } as never,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const steps = () => world.log.map(([step]) => step);

describe("a mail alert that is due", () => {
  it("checks the phone, its grant and the message, then both again before it is sent", async () => {
    kept.set(KEY, pending);
    await hub.alarm();
    expect(world.log).toEqual([
      ["devices"],
      ["devices"],
      ["grant", "u", email, "g1"],
      ["connection"],
      ["eligible", "m", "all"],
      ["devices"],
      ["connection"],
      [
        "send",
        "phone",
        {
          version: 2,
          userId: "u",
          email,
          historyId: "200",
          mode: "all",
          provider: "gmail",
          messageId: "m",
        },
      ],
    ]);
    expect(Object.fromEntries(kept)).toEqual({
      [RECEIPT]: "200",
      [`last:${email}`]: NOW,
      [`alerts:${email}`]: [{ id: "m", at: NOW, sessions: ["phone"] }],
    });
    expect(alarmAt).toBeNull();
  });

  it("waits until it is due, and drops a marker nothing verified", async () => {
    kept.set(KEY, { ...pending, due: NOW + 5 });
    kept.set("pending:other", { ...pending, verified: undefined });
    await hub.alarm();
    expect([...kept.keys()]).toEqual([KEY]);
    expect(world.log).toEqual([]);
    expect(alarmAt).toBe(NOW + 5);
  });

  it("goes to a phone once", async () => {
    kept.set(KEY, pending);
    kept.set(RECEIPT, "200");
    await hub.alarm();
    expect(steps()).toEqual(["devices"]);
    expect(kept.has(KEY)).toBe(false);
  });

  it("tells a phone in inbox mode of the inbox's message, if there is one", async () => {
    world.devices = [{ ...phone, notification_mode: "inbox" }];
    kept.set(KEY, pending);
    await hub.alarm();
    expect(steps()).not.toContain("grant");
    kept.set(KEY, {
      ...pending,
      inboxMessage: { ...verified, messageId: "i", folder: "INBOX", uidValidity: 4 },
    });
    await hub.alarm();
    expect(world.log.at(-1)![2]).toMatchObject({
      messageId: "i",
      mode: "inbox",
      folder: "INBOX",
      uidValidity: 4,
    });
  });

  it.each([
    ["the grant isn't ready", () => (world.ready = false), "grant"],
    ["the grant was replaced", () => (world.generation = "g2"), "connection"],
    ["the grant is gone", () => (world.generation = null), "connection"],
  ])("isn't sent when %s", async (_, change, last) => {
    change();
    kept.set(KEY, pending);
    await hub.alarm();
    expect(steps().at(-1)).toBe(last);
    expect([...kept.keys()]).toEqual([`last:${email}`]);
  });

  it.each([
    ["the phone signed out", () => (world.devices = []), null],
    ["its token changed", () => (world.devices = [{ ...phone, token: "new" }]), null],
    ["the grant was replaced", () => (world.generation = "g2"), null],
    [
      "its mode changed",
      () => (world.devices = [{ ...phone, notification_mode: "inbox" }]),
      NOW + 5000,
    ],
  ])("isn't sent when %s during the provider's answer", async (_, change, retryAt) => {
    world.eligible = async () => {
      change();
      return true;
    };
    kept.set(KEY, pending);
    await hub.alarm();
    expect(steps()).not.toContain("send");
    expect(kept.has(RECEIPT)).toBe(false);
    expect(alarmAt).toBe(retryAt);
  });

  it("is done with a message read meanwhile", async () => {
    world.eligible = async () => false;
    kept.set(KEY, pending);
    await hub.alarm();
    expect(kept.get(RECEIPT)).toBe("200");
    expect(kept.has(KEY)).toBe(false);
  });

  it.each([
    [new Error("down"), NOW + 30_000],
    [new NotificationFailure(false), NOW + 30_000],
    [new NotificationFailure(true), null],
  ])(
    "tries again after a provider's failure, unless the user must sign in: %#",
    async (error, at) => {
      world.eligible = () => Promise.reject(error);
      kept.set(KEY, pending);
      await hub.alarm();
      expect(alarmAt).toBe(at);
      expect(kept.get(KEY)).toEqual(at ? { ...pending, attempts: 1, due: at } : undefined);
    },
  );

  it.each([
    ["retry", 1, NOW + 60_000, undefined],
    ["retry", 2, null, undefined],
    [{ retryAfterMs: 7000 }, 0, NOW + 7000, undefined],
    ["rejected", 0, null, "200"],
    ["invalid", 0, null, "200"],
  ])("after Apple answers %j on try %i", async (result, attempts, at, receipt) => {
    world.send = async () => result;
    kept.set(KEY, { ...pending, attempts });
    await hub.alarm();
    expect(alarmAt).toBe(at);
    expect(kept.get(RECEIPT)).toBe(receipt);
    expect(steps().includes("invalidate")).toBe(result === "invalid");
    expect(kept.has(`alerts:${email}`)).toBe(false);
  });

  it("keeps no alert for IMAP, whose watcher can't tell when it's read", async () => {
    kept.set(KEY, { ...pending, verified: { ...verified, provider: "imap" } });
    await hub.alarm();
    expect(kept.get(RECEIPT)).toBe("200");
    expect(kept.has(`alerts:${email}`)).toBe(false);
  });

  it("leaves what arrived while it was sent for later", async () => {
    const next = { ...pending, historyId: "201" };
    world.send = async () => {
      kept.set(KEY, next);
      return "sent";
    };
    kept.set(KEY, pending);
    await hub.alarm();
    expect(kept.get(KEY)).toEqual({ ...next, due: NOW + 30_000 });
    expect(alarmAt).toBe(NOW + 30_000);
  });
});

describe("what a device reports", () => {
  const attached = vi.fn();
  const socket = { serializeAttachment: attached } as unknown as WebSocket;
  const say = (report: unknown) => hub.webSocketMessage(socket, JSON.stringify(report));

  it("ignores what isn't a report", async () => {
    await hub.webSocketMessage(socket, "not json");
    await hub.webSocketMessage(socket, new ArrayBuffer(1));
    await say({ type: "watching", session: "x".repeat(600) });
    await say({ type: "other", session: "s" });
    await say("watching");
    await say(null);
    expect(attached).not.toHaveBeenCalled();
  });

  it("keeps where a chat was last written to, never from the future or an older report", async () => {
    await say({ type: "sent", session: "s" });
    await say({ type: "sent", device: "ios" });
    await say({ type: "sent", session: "s", device: "ios", at: NOW - ORIGIN_TTL_MS });
    expect(kept.size).toBe(0);
    await say({ type: "sent", session: "s", device: "ios", at: NOW - 10 });
    await say({ type: "sent", session: "s", device: "web", at: NOW - 11 });
    expect(kept.get("origin:s")).toEqual({ device: "ios", at: NOW - 10 });
    await say({ type: "sent", session: "s", device: "web", at: NOW + 99 });
    expect(kept.get("origin:s")).toEqual({ device: "web", at: NOW });
    await say({ type: "sent", session: "t", device: "web", at: "soon" });
    expect(kept.get("origin:t")).toEqual({ device: "web", at: NOW });
  });
});
