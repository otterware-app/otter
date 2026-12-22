import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { NotificationMailbox } from "./notification-mailbox.ts";
import { NotificationFailure } from "./notification-connections.ts";
import type { Env } from "./env.ts";

const fixture = vi.hoisted(() => ({
  read: vi.fn(),
  queue: vi.fn(),
  connection: vi.fn(),
  status: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
vi.mock("cloudflare:sockets", () => ({ connect: vi.fn() }));
vi.mock("./log.ts", () => ({ log: vi.fn() }));
vi.mock("./notification-connections.ts", async (original) => ({
  ...(await original<typeof import("./notification-connections.ts")>()),
  connection: (...args: unknown[]) => attempt(() => fixture.connection(...args)),
}));
vi.mock("./notification-providers.ts", () => ({
  gmailCheck: (...args: unknown[]) => attempt(() => fixture.read(...args)),
}));
vi.mock("./push.ts", () => ({ devices: () => Effect.succeed([{ notification_mode: "all" }]) }));

const email = "mail@example.com";
const row = { user_id: "owner", email, provider: "gmail", generation: "first", status: "ready" };
const noMail = { messages: [], cursor: { provider: "gmail", historyId: "1" } };

function setup() {
  const data = new Map<string, unknown>([["identity", { userId: "owner", email }]]);
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => data.get(key),
    delete: async (key: string) => data.delete(key),
    deleteAll: async () => data.clear(),
    put: async (k: string | Record<string, unknown>, v?: unknown) => {
      if (typeof k === "string") data.set(k, v);
      else for (const [key, value] of Object.entries(k)) data.set(key, value);
    },
    transaction: async (f: (tx: unknown) => Promise<unknown>) => f(storage),
    list: async ({ prefix }: { prefix: string }) =>
      new Map([...data].filter(([key]) => key.startsWith(prefix))),
    getAlarm: async () => alarm,
    setAlarm: async (value: number) => {
      alarm = value;
    },
    deleteAlarm: async () => {
      alarm = null;
    },
  };
  const ctx = { storage, blockConcurrencyWhile: (run: () => Promise<void>) => run() };
  const hub = {
    queueVerifiedPush: fixture.queue,
    publish: vi.fn(async () => 1),
    notificationModes: async () => ({}),
    mailAlerts: async () => [],
  };
  const getHub = vi.fn(() => hub);
  const env = {
    USER_HUB: { idFromName: (id: string) => id, get: getHub },
    DB: {
      prepare: () => ({
        bind: (value: string) => ({
          all: async () => {
            await fixture.status(value);
            return { results: [] };
          },
        }),
      }),
    },
  };
  return {
    data,
    hub,
    getHub,
    storage,
    mailbox: new NotificationMailbox(ctx as unknown as DurableObjectState, env as unknown as Env),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  fixture.read.mockResolvedValue(noMail);
  fixture.connection.mockResolvedValue(row);
  fixture.queue.mockResolvedValue(undefined);
  fixture.status.mockResolvedValue(undefined);
});

const startupReset =
  "Internal error while starting up Durable Object storage caused object to be reset; reference = test123";

it.each([
  ["a retryable error", Object.assign(new Error("internal error"), { retryable: true })],
  ["a storage startup reset", new Error(startupReset)],
] as const)("delivers once on a fresh hub when the settings read hits %s", async (_, reset) => {
  const { mailbox, hub, getHub } = setup();
  getHub.mockReturnValueOnce({
    ...hub,
    notificationModes: vi.fn().mockRejectedValue(reset),
    publish: vi.fn().mockRejectedValue(reset),
  });
  fixture.read.mockResolvedValueOnce({ ...noMail, messages: [{ messageId: "10", inbox: true }] });
  await mailbox.alarm();
  expect(getHub).toHaveBeenCalledTimes(2);
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(fixture.queue).toHaveBeenCalledOnce();
  expect(hub.publish).toHaveBeenCalledOnce();
});

it("does not retry an overloaded hub or unrelated settings failures", async () => {
  for (const error of [
    Object.assign(new Error(startupReset), { overloaded: true }),
    Object.assign(new Error(startupReset), { retryable: false }),
    new Error("internal error"),
  ]) {
    const { mailbox, hub, getHub } = setup();
    hub.notificationModes = vi.fn().mockRejectedValue(error);
    await expect(mailbox.alarm()).rejects.toBe(error);
    expect(getHub).toHaveBeenCalledOnce();
  }
});

it("leaves pending mail untouched when the mode lookup still fails", async () => {
  const { mailbox, hub, getHub, data } = setup();
  const reset = Object.assign(new Error("internal error"), { retryable: true });
  hub.notificationModes = vi
    .fn()
    .mockRejectedValueOnce(new Error(startupReset))
    .mockRejectedValue(reset);
  data.set("outbox:12", { generation: row.generation, sequence: "12" });
  await expect(mailbox.alarm()).rejects.toBe(reset);
  expect(getHub).toHaveBeenCalledTimes(2);
  expect(data.has("outbox:12")).toBe(true);
  expect(fixture.read).not.toHaveBeenCalled();
  expect(fixture.queue).not.toHaveBeenCalled();
  expect(hub.publish).not.toHaveBeenCalled();
});

it("replays the committed arrival before trying another provider read", async () => {
  const { data, mailbox, hub } = setup();
  fixture.read.mockResolvedValueOnce({ ...noMail, messages: [{ messageId: "10", inbox: true }] });
  fixture.queue.mockRejectedValueOnce(new NotificationFailure(false));
  await mailbox.alarm();
  const sequence = data.get("sequence");
  expect(data.get("cursor")).toEqual(noMail.cursor);
  const key = "outbox:" + sequence;
  expect(data.has(key)).toBe(true);
  expect(hub.publish).not.toHaveBeenCalled();
  fixture.read.mockRejectedValueOnce(new NotificationFailure(false));
  await mailbox.alarm();
  expect(fixture.queue).toHaveBeenCalledTimes(2);
  expect(fixture.queue.mock.calls[0]).toEqual(fixture.queue.mock.calls[1]);
  expect(data.has(key)).toBe(false);
  expect(hub.publish).toHaveBeenCalledOnce();
  expect(fixture.queue.mock.invocationCallOrder[1]).toBeLessThan(
    fixture.read.mock.invocationCallOrder[1]!,
  );
});

it("coalesces overlapping alarms and ignores a late result after stop", async () => {
  const { mailbox, data, storage } = setup();
  let resolve!: (value: unknown) => void;
  fixture.read.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const pending = Promise.all([mailbox.alarm(), mailbox.alarm()]);
  await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  await mailbox.stop();
  await pending;
  resolve({ ...noMail, messages: [{ messageId: "12", inbox: true }] });
  await Promise.resolve();
  expect(data.size).toBe(0);
  expect(await storage.getAlarm()).toBeNull();
  expect(fixture.queue).not.toHaveBeenCalled();
  expect(fixture.status).not.toHaveBeenCalled();
});

it("a stale authorization failure cannot cancel the replacement grant's alarm", async () => {
  const { mailbox, storage } = setup();
  let reject!: (error: Error) => void;
  fixture.read.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const first = mailbox.alarm();
  await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  fixture.connection.mockResolvedValue({ ...row, generation: "second" });
  await mailbox.start("owner", email);
  reject(new NotificationFailure(true));
  await first;
  expect(fixture.status.mock.calls).toEqual([["ready"]]);
  expect(await storage.getAlarm()).toBeGreaterThan(Date.now());
});

it("drops a stale grant's pending arrivals before any delivery", async () => {
  const { mailbox, data } = setup();
  data.set("outbox:12", {
    sequence: "12",
    generation: "old",
    provider: "gmail",
    messageId: "1234",
    inbox: true,
  });
  await mailbox.alarm();
  expect(data.has("outbox:12")).toBe(false);
  expect(fixture.queue).not.toHaveBeenCalled();
});
