import { answering, gate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { MessageSummary } from "@otter/contracts/mail-model";
import { accountDb, setState, state } from "@otter/runtime/identity/account-store";
import { atomic } from "@otter/extension-mail/core/storage/database";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import { listSchedules, processDue } from "@otter/extension-mail/core/sync/mail-schedule";
import { type Platform } from "@otter/runtime/platform";
import { openTestHost } from "@otter/runtime/test-host";

const { getAccount } = vi.hoisted(() => ({ getAccount: vi.fn() }));
vi.mock("@otter/runtime/connections/account-store", () => ({
  grantsService: () => true,
  getAccount: answering(getAccount),
  imapSettingsOf: () => undefined,
  assertMailboxActive: () => {},
}));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => {
    throw new Error("Unexpected provider call");
  },
}));
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({ updateDockBadge: () => Effect.void }));

const id = "me@example.test";
const message: MessageSummary = {
  id: "m",
  threadId: "t",
  subject: "First",
  date: 1,
  fromName: "Sender",
  fromEmail: "sender@example.test",
  to: id,
  snippet: "",
  labelIds: ["INBOX"],
  unread: false,
  starred: false,
  hasAttachments: false,
};

const databases: DatabaseSync[] = [];
let current: DatabaseSync;
let release: (() => void) | undefined;
const makeBridge = () => ({
  exec: vi.fn((sql: string) => current.exec(sql)),
  prepare: vi.fn((sql: string) => current.prepare(sql)),
});
let bridge: ReturnType<typeof makeBridge>;
const host = { database: () => bridge, broadcast: vi.fn(), log: vi.fn() } as unknown as Platform;

function open() {
  release?.();
  current = new DatabaseSync(":memory:");
  databases.push(current);
  release = openTestHost(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge = makeBridge();
  open();
});
afterEach(() => {
  release?.();
  release = undefined;
  for (const handle of databases.splice(0)) handle.close();
});

it("recreates account tables without reading the first host's state or outbox", async () => {
  await Effect.runPromise(setState("user", "first"));
  await Effect.runPromise(
    (await Effect.runPromise(accountDb))`INSERT INTO agent_outbox (mutation) VALUES (${"{}"})`,
  );
  expect(await Effect.runPromise(state("user"))).toBe("first");
  open();
  expect(await Effect.runPromise(state("user"))).toBeNull();
  expect(
    await Effect.runPromise((await Effect.runPromise(accountDb))`SELECT * FROM agent_outbox`),
  ).toEqual([]);
  await Effect.runPromise(setState("user", "second"));
  expect(await Effect.runPromise(state("user"))).toBe("second");
});

it("binds prepared mail reads and schema setup to each instance behind a reused bridge", async () => {
  const inbox = async () =>
    (await Effect.runPromise(store.getThreadsPage(id, "INBOX", 0, 10))).messages;
  await Effect.runPromise(store.upsertMessages(id, [message]));
  expect(await inbox()).toMatchObject([{ subject: "First" }]);
  const prepares = bridge.prepare.mock.calls.length;
  await inbox();
  expect(bridge.prepare).toHaveBeenCalledTimes(prepares);
  open();
  expect(await inbox()).toEqual([]);
  await Effect.runPromise(store.upsertMessages(id, [{ ...message, subject: "Second" }]));
  expect(await inbox()).toMatchObject([{ subject: "Second" }]);
  expect(bridge.prepare.mock.calls.filter(([sql]) => sql === "PRAGMA user_version")).toHaveLength(
    2,
  );
});

it("keeps individual database handles separate while the same host is running", async () => {
  const first = { database: current, bridge };
  await Effect.runPromise(setState("user", "first"));
  const opened = first.bridge.exec.mock.calls.length;
  current = new DatabaseSync(":memory:");
  databases.push(current);
  bridge = makeBridge();
  expect(await Effect.runPromise(state("user"))).toBeNull();
  await Effect.runPromise(setState("user", "second"));
  expect(await Effect.runPromise(state("user"))).toBe("second");
  current = first.database;
  bridge = first.bridge;
  expect(await Effect.runPromise(state("user"))).toBe("first");
  expect(bridge.exec).toHaveBeenCalledTimes(opened);
});

it("reuses active statements without retaining every search query shape", async () => {
  const sql = await Effect.runPromise(accountDb);
  const statement = async (text: string) => {
    await Effect.runPromise(sql.unsafe(text));
    return bridge.prepare.mock.results[
      bridge.prepare.mock.calls.findLastIndex(([query]) => query === text)
    ].value;
  };
  const recent = await statement("SELECT 'recent'");
  const idle = await statement("SELECT 'idle'");
  for (let i = 0; i < 250; i++) {
    await statement("SELECT " + i);
    await statement("SELECT 'recent'");
  }
  expect(await statement("SELECT 'recent'")).toBe(recent);
  expect(await statement("SELECT 'idle'")).not.toBe(idle);
});

it("migrates the previous nine-column schedule on a reused bridge and keeps its row", async () => {
  expect(await Effect.runPromise(listSchedules())).toEqual([]);
  open();
  current.exec(`CREATE TABLE mail_schedule (
    id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL, dueAt INTEGER NOT NULL,
    state TEXT NOT NULL, subject TEXT NOT NULL, threadId TEXT, payload TEXT, error TEXT);
    INSERT INTO mail_schedule VALUES ('queued', 'me', 'send', 1, 'pending', 'Retained', NULL, '{}', NULL)`);
  expect(await Effect.runPromise(listSchedules())).toMatchObject([
    { id: "queued", subject: "Retained", onServer: false },
  ]);
  expect(current.prepare("SELECT * FROM mail_schedule_origins").all()).toEqual([]);
});

it("initializes scheduling once and retries a failed migration before caching it", async () => {
  bridge.exec.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  await expect(Effect.runPromise(listSchedules())).rejects.toThrow("Unavailable");
  expect(await Effect.runPromise(listSchedules())).toEqual([]);
  const count = bridge.exec.mock.calls.length;
  expect(await Effect.runPromise(listSchedules())).toEqual([]);
  expect(bridge.exec).toHaveBeenCalledTimes(count);
});

it("preserves transaction defaults and rolls back failed account and mail writes", async () => {
  const sql = await Effect.runPromise(accountDb);
  const write = (value = "default") => Effect.as(setState("user", value), value);
  expect(await Effect.runPromise(sql.withTransaction(write()))).toBe("default");
  const discard = Effect.fail(new Error("discard"));
  await expect(
    Effect.runPromise(sql.withTransaction(Effect.andThen(write("discard"), discard))),
  ).rejects.toThrow("discard");
  expect(await Effect.runPromise(state("user"))).toBe("default");
  await expect(
    Effect.runPromise(atomic(Effect.andThen(store.setKv("pending", "discard"), discard))),
  ).rejects.toThrow("discard");
  expect(await Effect.runPromise(store.getKv("pending"))).toBeNull();
});

it("does not suppress the next backend's scheduler while an earlier account lookup settles", async () => {
  const started = gate(),
    resume = gate();
  getAccount.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
    return { id };
  });
  const insert = async (server: string | null) => {
    await Effect.runPromise(listSchedules());
    current
      .prepare(`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,payload,serverId)
      VALUES ('queued', ?, 'send', 1, 'pending', 'Queued', '{}', ?)`)
      .run(id, server);
  };
  await insert(null);
  const first = Effect.runPromise(processDue);
  await started.promise;
  try {
    bridge = makeBridge();
    open();
    await insert("already held by server");
    await Effect.runPromise(processDue);
    expect(await Effect.runPromise(listSchedules())).toEqual([]);
  } finally {
    resume.resolve();
    await first;
  }
});
