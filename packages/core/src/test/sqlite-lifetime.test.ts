import { answering, gate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { MessageSummary } from "@otter/contracts/mail-model";
import { accountDb, setState, state, transaction } from "@otter/runtime/identity/account-store";
import { inTransaction } from "@otter/extension-mail/core/storage/database";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import { listSchedules, processDue } from "@otter/extension-mail/core/sync/mail-schedule";
import { claimPlatform, type Platform } from "@otter/runtime/platform";
import { stmt } from "@otter/runtime/sqlite";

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
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({ updateDockBadge: () => {} }));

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
  release = claimPlatform(host);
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

it("recreates account tables without reading the first host's state or outbox", () => {
  setState("user", "first");
  accountDb().prepare("INSERT INTO agent_outbox (mutation) VALUES (?)").run("{}");
  expect(state("user")).toBe("first");
  open();
  expect(state("user")).toBeNull();
  expect(accountDb().prepare("SELECT * FROM agent_outbox").all()).toEqual([]);
  setState("user", "second");
  expect(state("user")).toBe("second");
});

it("binds prepared mail reads and schema setup to each instance behind a reused bridge", () => {
  const inbox = () => store.getThreadsPage(id, "INBOX", 0, 10).messages;
  store.upsertMessages(id, [message]);
  expect(inbox()).toMatchObject([{ subject: "First" }]);
  const prepares = bridge.prepare.mock.calls.length;
  inbox();
  expect(bridge.prepare).toHaveBeenCalledTimes(prepares);
  open();
  expect(inbox()).toEqual([]);
  store.upsertMessages(id, [{ ...message, subject: "Second" }]);
  expect(inbox()).toMatchObject([{ subject: "Second" }]);
  expect(bridge.prepare.mock.calls.filter(([sql]) => sql === "PRAGMA user_version")).toHaveLength(
    2,
  );
});

it("keeps individual database handles separate while the same host is running", () => {
  const first = { database: current, bridge };
  setState("user", "first");
  const opened = first.bridge.exec.mock.calls.length;
  current = new DatabaseSync(":memory:");
  databases.push(current);
  bridge = makeBridge();
  expect(state("user")).toBeNull();
  setState("user", "second");
  expect(state("user")).toBe("second");
  current = first.database;
  bridge = first.bridge;
  expect(state("user")).toBe("first");
  expect(bridge.exec).toHaveBeenCalledTimes(opened);
});

it("reuses active statements without retaining every search query shape", () => {
  const db = accountDb();
  const recent = stmt(db, "SELECT 'recent'");
  const idle = stmt(db, "SELECT 'idle'");
  for (let i = 0; i < 250; i++) {
    stmt(db, "SELECT " + i);
    stmt(db, "SELECT 'recent'");
  }
  expect(stmt(db, "SELECT 'recent'")).toBe(recent);
  expect(stmt(db, "SELECT 'idle'")).not.toBe(idle);
});

it("migrates the previous nine-column schedule on a reused bridge and keeps its row", () => {
  expect(listSchedules()).toEqual([]);
  open();
  current.exec(`CREATE TABLE mail_schedule (
    id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL, dueAt INTEGER NOT NULL,
    state TEXT NOT NULL, subject TEXT NOT NULL, threadId TEXT, payload TEXT, error TEXT);
    INSERT INTO mail_schedule VALUES ('queued', 'me', 'send', 1, 'pending', 'Retained', NULL, '{}', NULL)`);
  expect(listSchedules()).toMatchObject([{ id: "queued", subject: "Retained", onServer: false }]);
  expect(current.prepare("SELECT * FROM mail_schedule_origins").all()).toEqual([]);
});

it("initializes scheduling once and retries a failed migration before caching it", () => {
  bridge.exec.mockImplementationOnce(() => {
    throw new Error("Unavailable");
  });
  expect(listSchedules).toThrow("Unavailable");
  expect(listSchedules()).toEqual([]);
  const count = bridge.exec.mock.calls.length;
  expect(listSchedules()).toEqual([]);
  expect(bridge.exec).toHaveBeenCalledTimes(count);
});

it("preserves transaction defaults and rolls back failed account and mail writes", () => {
  const write = (value = "default") => {
    setState("user", value);
    return value;
  };
  expect(transaction(accountDb(), write)).toBe("default");
  expect(() =>
    transaction(accountDb(), () => {
      setState("user", "discard");
      throw new Error("discard");
    }),
  ).toThrow("discard");
  expect(state("user")).toBe("default");
  expect(() =>
    inTransaction(() => {
      store.setKv("pending", "discard");
      throw new Error("discard");
    }),
  ).toThrow("discard");
  expect(store.getKv("pending")).toBeNull();
});

it("does not suppress the next backend's scheduler while an earlier account lookup settles", async () => {
  const started = gate(),
    resume = gate();
  getAccount.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
    return { id };
  });
  const insert = (server: string | null) => {
    listSchedules();
    current
      .prepare(`INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,payload,serverId)
      VALUES ('queued', ?, 'send', 1, 'pending', 'Queued', '{}', ?)`)
      .run(id, server);
  };
  insert(null);
  const first = Effect.runPromise(processDue);
  await started.promise;
  try {
    bridge = makeBridge();
    open();
    insert("already held by server");
    await Effect.runPromise(processDue);
    expect(listSchedules()).toEqual([]);
  } finally {
    resume.resolve();
    await first;
  }
});
