import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";

import {
  agentKey,
  mailboxKey,
  type AgentChange,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import type { RelayAccount, RelayEvent } from "@otter/contracts/relay";
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { TestCoreOptions } from "../testing.ts";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { MailAccount } from "@otter/contracts/mail-model";

const readSync = S.decodeUnknownSync(
  S.Struct({ since: S.Finite, mutations: S.Array(S.Struct({ id: S.Finite })) }),
);
const GMAIL = "gmail.googleapis.com";
const RELAY = "http://relay.test";
const TOPIC = "projects/test/topics/gmail-push";

const gmail: MailAccount = { id: "Live@Gmail.test", email: "Live@Gmail.test", name: "Live" };
const signedOut: MailAccount = { id: "out@gmail.test", email: "out@gmail.test", name: "Out" };
const imapSettings = {
  username: "me@fastmail.test",
  imap: { host: "imap.fastmail.test", port: 993, security: "tls" as const },
  smtp: { host: "smtp.fastmail.test", port: 465, security: "tls" as const },
};
const imap: MailAccount = {
  id: "me@fastmail.test",
  email: "me@fastmail.test",
  name: "Fastmail",
  provider: "imap",
  imap: imapSettings,
};

const relayAccount = (account: MailAccount): RelayAccount => ({
  email: account.email.toLowerCase(),
  provider: account.provider ?? "gmail",
  imap: account.imap ?? null,
});

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  private listeners = new Map<string, ((event: unknown) => void)[]>();

  readonly options: unknown[];

  constructor(
    readonly url: string,
    ...options: unknown[]
  ) {
    this.options = options;
    FakeSocket.all.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  send(): void {}

  close(code = 1000): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", { code });
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit("open", {});
  }

  event(event: RelayEvent): void {
    this.emit("message", { data: JSON.stringify(event) });
  }
}

const socket = () => FakeSocket.all.at(-1)!;

type Call = { method: string; host: string; path: string; account: string | null; body?: unknown };

let calls: Call[];
let relayAccounts: RelayAccount[];
let historyGate: Promise<void> | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
  const method = init?.method ?? "GET";
  const auth = new Headers(init?.headers).get("authorization") ?? "";
  const account = auth.startsWith("Bearer gmail:") ? auth.slice("Bearer gmail:".length) : null;
  calls.push({
    method,
    host: url.host,
    path: url.pathname,
    account,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });

  if (url.origin === RELAY) {
    const route = `${method} ${url.pathname}`;
    if (route === "GET /v1/me") {
      return json({
        user: { id: "u1", email: "me@otter.test", name: null, picture: null },
        pushTopic: TOPIC,
      });
    }
    if (route === "GET /v1/accounts") return json({ accounts: relayAccounts });
    if (route === "POST /v1/agent-sync") {
      const request = readSync(JSON.parse(String(init?.body)));
      const agent = { id: "gateway", kind: "openclaw", name: "OpenClaw", settings: {}, addedAt: 1 };
      const changes = [{ key: agentKey(agent.id), value: agent }, ...storeChanges];
      return json({
        version: changes.length,
        lastMutationId: request.mutations.at(-1)?.id ?? 0,
        changes: changes.slice(request.since),
        more: false,
      } satisfies AgentSyncResponse);
    }
    if (method === "PUT" || method === "DELETE") return new Response(null, { status: 204 });
    return json({ error: "not found" }, 404);
  }

  if (url.host === GMAIL) {
    const path = url.pathname.replace("/gmail/v1/users/me", "");
    if (path === "/watch") {
      return json({
        historyId: "100",
        expiration: String(time.clock.currentTimeMillisUnsafe() + 7 * 24 * 60 * 60_000),
      });
    }
    if (path === "/history") {
      if (historyGate) await historyGate;
      return json({ historyId: "101" });
    }
    if (path === "/labels") return json({ labels: [] });
    if (path === "/drafts") return json({ drafts: [] });
    if (path === "/settings/sendAs") return json({ sendAs: [] });
  }
  return json({ error: { message: "not in this test" } }, 404);
}

const gmailCalls = (path: string, account?: string) =>
  calls.filter(
    (c) =>
      c.host === GMAIL && c.path.endsWith(path) && (account === undefined || c.account === account),
  );
let storeChanges: AgentChange[] = [];

const relayCalls = (route: string) =>
  calls.filter((c) => c.host === "relay.test" && `${c.method} ${c.path}` === route);

let broadcasts: { channel: string; params?: unknown }[];
let time: Awaited<ReturnType<typeof import("@otter/runtime/testing").testClock>>;
let imapWatch: { accountId: string; onChange: Effect.Effect<void>; stopped: boolean } | null;
let imapSyncs: string[];

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function boot({
  kind = "desktop",
  ...options
}: { kind?: Platform["kind"] } & TestCoreOptions = {}) {
  vi.resetModules();
  const { mockHttp, testClock } = await import("@otter/runtime/testing");
  time = await testClock();
  onTestFinished(time.close);
  await time.run(time.clock.setTime(Date.parse("2026-09-29T12:00:00Z")));
  const context = Context.make(Clock.Clock, {
    ...time.clock,
    sleep: (duration) => Clock.Clock.defaultValue().sleep(duration),
  });
  const run = Effect.runPromiseWith(context);
  mockHttp(fakeFetch);
  const { setTestHost } = await import("@otter/runtime/test-host");
  const { startCore } = await import("../testing.ts");
  const mailSync = await import("@otter/extension-mail/core/sync/mail-sync");
  const mailStore = await import("@otter/extension-mail/core/storage/mail-store");
  const { imapProvider } = await import("@otter/extension-mail/core/providers/imap/index");

  imapProvider.sync = (accountId) =>
    Effect.sync(() => {
      imapSyncs.push(accountId);
    });
  imapProvider.watch = (accountId, onChange) => {
    imapWatch = { accountId, onChange, stopped: false };
    const watch = imapWatch;
    return Effect.never.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          watch.stopped = true;
        }),
      ),
    );
  };

  const files = new Map<string, Uint8Array>([
    ["accounts.json", new TextEncoder().encode(JSON.stringify([gmail, signedOut, imap]))],
  ]);
  const secrets = new Map<string, string>([
    [
      "otter-session",
      JSON.stringify({ token: "otter-token", user: { id: "u1", email: "me@otter.test" } }),
    ],
    [`imap-password:${imap.id}`, "secret"],
  ]);
  const database = new DatabaseSync(":memory:") as unknown as SqlDatabase;
  const unused = () => {
    throw new Error("Not in this test.");
  };
  const platform: Platform = {
    kind,
    appVersion: "test",
    log: () => {},
    database: () => database,
    files: {
      read: async (path) => files.get(path) ?? null,
      write: async (path, data) => {
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      remove: async (path) => {
        files.delete(path);
      },
      list: async () => [],
    },
    secrets: {
      get: async (name) => secrets.get(name) ?? null,
      set: async (name, value) => {
        secrets.set(name, value);
      },
      delete: async (name) => {
        secrets.delete(name);
      },
    },
    userFiles: { open: unused, save: unused, pick: unused },
    google: {
      load: () => Effect.void,
      addAccount: unused,
      cancelSignIn: () => {},
      isSignedIn: (accountId) => accountId === gmail.id,
      getAccessToken: (accountId) => Effect.succeed(`gmail:${accountId}`),
      getIdToken: unused,
      removeTokens: () => Effect.void,
    },
    connect: unused,
    relayUrl: RELAY,
    relaySession: "bearer",
    broadcast: (channel, params) => broadcasts.push({ channel, params }),
    notify: () => {},
    setUnreadCount: () => {},
    onResume: () => () => {},

    offlineDownloads: false,
  };

  setTestHost(platform);
  await Effect.runPromise(
    mailStore.setSyncState(gmail.id, { fullSyncDone: true, historyId: "50" }),
  );
  await Effect.runPromise(mailStore.setKv(`spamTrashBackfilled:${gmail.id}`, "1"));
  await Effect.runPromise(
    mailStore.setKv(
      "otter:linkedAccounts",
      JSON.stringify([gmail, signedOut, imap].map((a) => a.email.toLowerCase())),
    ),
  );

  const backend = await startCore(platform, [], { ...options, context });
  onTestFinished(backend.shutdown);
  return { mailSync, mailStore, backend, run };
}

async function goLive(): Promise<void> {
  await until(() => FakeSocket.all.length > 0, "the event stream");
  socket().open();
  await until(() => gmailCalls("/watch").length > 0, "the watch");
  await until(() => gmailCalls("/history", gmail.id).length >= 2, "the catch-up sync");
  await settle();
}

beforeEach(() => {
  calls = [];
  broadcasts = [];
  imapWatch = null;
  imapSyncs = [];
  historyGate = null;
  relayAccounts = [gmail, signedOut, imap].map(relayAccount);
  storeChanges = [];
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(async () => {
  const { realtime } = await import("@otter/runtime/identity/realtime");
  realtime.current().stop();
  vi.unstubAllGlobals();
});

describe("Gmail realtime", { timeout: 15_000 }, () => {
  it("opens the event stream with the session, and reports it live", async () => {
    await boot();
    await goLive();
    expect(socket().url).toBe("ws://relay.test/v1/events");
    expect(socket().options).toEqual([{ headers: { Authorization: "Bearer otter-token" } }]);
    const states = broadcasts
      .filter((b) => b.channel === "otter:state")
      .map((b) => (b.params as { realtime: string }).realtime);
    expect(states.at(-1)).toBe("live");
    expect(relayCalls("GET /v1/me").length).toBeGreaterThan(0);
    expect(relayCalls("GET /v1/accounts").length).toBeGreaterThan(0);
    expect(relayCalls("POST /v1/agent-sync").length).toBeGreaterThan(0);
  });

  it("returns a watch storage failure to the per-mailbox handler", async () => {
    await boot();
    const state = await import("@otter/runtime/connections/state");
    const { renewWatch } = await import("@otter/extension-mail/core/providers/gmail/watch");
    const { SqlError, classifySqliteError } = await import("effect/sql/SqlError");
    const error = new SqlError({ reason: classifySqliteError(new Error("Cannot read the watch")) });
    const read = vi.spyOn(state, "getKv").mockReturnValueOnce(Effect.fail(error));
    try {
      const result = await Effect.runPromise(Effect.result(renewWatch(gmail.id, TOPIC)));
      expect(result).toMatchObject({ _tag: "Failure", failure: error });
    } finally {
      read.mockRestore();
    }
  });

  it("watches exactly the linked, signed-in Gmail accounts, once a day", async () => {
    await boot();
    await goLive();
    expect(gmailCalls("/watch").map((c) => c.account)).toEqual([gmail.id]);

    socket().event({ type: "accounts" });
    await until(() => relayCalls("GET /v1/accounts").length >= 2, "the refresh");
    await settle();
    expect(gmailCalls("/watch")).toHaveLength(1);

    await time.adjust(25 * 60 * 60_000);
    socket().event({ type: "accounts" });
    await until(() => gmailCalls("/watch").length === 2, "the renewal");
    expect(gmailCalls("/watch").map((c) => c.account)).toEqual([gmail.id, gmail.id]);
  });

  it("syncs the account a mail event names, at once, as a push", async () => {
    await boot();
    await goLive();
    const before = gmailCalls("/history", gmail.id).length;
    const started = broadcasts.filter((b) => b.channel === "gmail:sync-started").length;
    const imapBefore = imapSyncs.length;

    socket().event({ type: "mail", email: "live@gmail.test", historyId: "101" });
    await until(() => gmailCalls("/history", gmail.id).length === before + 1, "the push sync");
    expect(broadcasts.filter((b) => b.channel === "gmail:sync-started").length).toBe(started + 1);
    await settle();
    expect(imapSyncs.length).toBe(imapBefore);

    socket().event({ type: "mail", email: "live@gmail.test", historyId: "102" });
    await until(() => gmailCalls("/history", gmail.id).length === before + 2, "the next push");

    socket().event({ type: "mail", email: "elsewhere@gmail.test", historyId: "1" });
    await settle();
    expect(gmailCalls("/history").length).toBe(before + 2);
  });

  it("runs once more after the running sync when pushes arrive during it", async () => {
    await boot();
    await goLive();
    const before = gmailCalls("/history", gmail.id).length;
    let release!: () => void;
    historyGate = new Promise((resolve) => (release = resolve));

    socket().event({ type: "mail", email: "live@gmail.test", historyId: "101" });
    await until(() => gmailCalls("/history", gmail.id).length === before + 1, "the push sync");
    socket().event({ type: "mail", email: "live@gmail.test", historyId: "102" });
    socket().event({ type: "mail", email: "live@gmail.test", historyId: "103" });
    await settle();
    expect(gmailCalls("/history", gmail.id).length).toBe(before + 1);

    historyGate = null;
    release();
    await until(() => gmailCalls("/history", gmail.id).length === before + 2, "the rerun");
    await settle();
    expect(gmailCalls("/history", gmail.id).length).toBe(before + 2);
  });

  it("leaves pushed Gmail accounts to their pushes on timer ticks, with an IMAP watch alongside", async () => {
    const { mailSync, run } = await boot();
    await goLive();
    await until(() => imapWatch !== null, "the IMAP watch");
    const history = () => gmailCalls("/history", gmail.id).length;
    const before = history();

    await run(imapWatch!.onChange);
    await until(() => imapSyncs.length >= 2, "the IMAP push sync");
    await settle();

    const imapBefore = imapSyncs.length;
    void run(mailSync.syncAllAccounts({ force: true, trigger: "timer" }));
    await settle();
    expect(history()).toBe(before);
    expect(imapSyncs.length).toBe(imapBefore);

    socket().event({ type: "accounts" });
    await until(() => relayCalls("GET /v1/accounts").length >= 2, "the refresh");
    await settle();
    void run(mailSync.syncAllAccounts({ force: true, trigger: "timer" }));
    await settle();
    expect(history()).toBe(before);
    expect(imapSyncs.length).toBe(imapBefore);

    await time.adjust(5 * 60_000 + 1);
    void run(mailSync.syncAllAccounts({ force: true, trigger: "timer" }));
    await until(() => history() === before + 1, "the fallback poll");
    await until(() => imapSyncs.length === imapBefore + 1, "the IMAP fallback poll");
  });

  it("polls Gmail on every tick again once the event stream drops", async () => {
    const { mailSync, run } = await boot();
    await goLive();
    await until(() => imapWatch !== null, "the IMAP watch");
    await run(imapWatch!.onChange);
    await until(() => imapSyncs.length >= 2, "the IMAP push sync");
    await settle();
    const before = gmailCalls("/history", gmail.id).length;
    const imapBefore = imapSyncs.length;

    socket().close(1006);
    await settle();
    const states = broadcasts
      .filter((b) => b.channel === "otter:state")
      .map((b) => (b.params as { realtime: string }).realtime);
    expect(states.at(-1)).toBe("connecting");

    void run(mailSync.syncAllAccounts({ force: true, trigger: "timer" }));
    await until(() => gmailCalls("/history", gmail.id).length === before + 1, "the poll");
    await settle();
    expect(imapSyncs.length).toBe(imapBefore);
  });

  it("refreshes the links, and follows the account's store, when the relay says they changed", async () => {
    await boot();
    await goLive();
    const accounts = relayCalls("GET /v1/accounts").length;
    socket().event({ type: "accounts" });
    await until(() => relayCalls("GET /v1/accounts").length === accounts + 1, "the refresh");

    const changed = broadcasts.filter((b) => b.channel === "gmail:accounts-changed").length;
    const added = { email: "new@gmail.test", provider: "gmail", name: "New", addedAt: 5 };
    storeChanges = [{ key: mailboxKey(added.email), value: added }];
    socket().event({ type: "agent-sync", email: "" });
    await until(
      () => broadcasts.filter((b) => b.channel === "gmail:accounts-changed").length > changed,
      "accounts-changed",
    );
    const { getAccount } = await import("@otter/runtime/connections/account-store");
    expect(await Effect.runPromise(getAccount("new@gmail.test"))).toMatchObject({
      name: "New",
    });
  });

  it("sends the previous iPhone install's queued edits under their original exchange IDs", async () => {
    const mutation = { op: "chat.set", chat: { id: "fixture-chat", title: "Changed offline" } };
    const previous = JSON.stringify({
      client: "previous-client",
      since: 42,
      sent: 13,
      nextId: 14,
      outbox: [{ id: 13, mutation }],
    });
    const existingAgentOutbox = vi.fn(async () => previous);
    await boot({
      kind: "mobile",
      modules: [],
      existingDeviceId: "previous-device",
      existingAgentOutbox,
    });
    const { deviceId, syncAccountData } = await import("@otter/runtime/identity/account-sync");
    await Effect.runPromise(syncAccountData());
    expect(existingAgentOutbox).toHaveBeenCalledWith("u1");
    expect(await Effect.runPromise(deviceId)).toBe("previous-device");
    const exchanges = () => calls.filter((call) => call.path === "/v1/agent-sync");
    expect(exchanges()[0]?.body).toEqual({
      client: "previous-client",
      since: 0,
      mutations: [{ id: 13, mutation }],
    });
    await Effect.runPromise(syncAccountData());
    expect(existingAgentOutbox).toHaveBeenCalledTimes(1);
    expect(exchanges().at(-1)?.body).toMatchObject({ mutations: [] });
  });

  it("loads the phone's agents before the event stream opens", async () => {
    await boot({ kind: "mobile", modules: [] });
    const { hasEntry } = await import("@otter/runtime/identity/account-sync");
    await until(
      () => Effect.runPromise(hasEntry(agentKey("gateway"))),
      "the agent pulled over HTTP",
    );
    expect(socket().readyState).toBe(FakeSocket.CONNECTING);
  });

  it("starts no mail or calendar on a phone without them", async () => {
    const { backend } = await boot({ kind: "mobile", modules: [] });
    await until(() => FakeSocket.all.length > 0, "the event stream");
    expect(socket().options).toEqual([
      undefined,
      { headers: { Authorization: "Bearer otter-token" } },
    ]);
    socket().open();
    await until(() => relayCalls("POST /v1/agent-sync").length > 0, "the account's store");

    socket().event({ type: "accounts" });
    socket().event({ type: "mail", email: "live@gmail.test", historyId: "101" });
    socket().event({ type: "calendar", email: "live@gmail.test" });
    await settle();
    expect(calls.filter((c) => c.host === GMAIL)).toEqual([]);
    expect(relayCalls("GET /v1/accounts")).toEqual([]);
    expect(imapWatch).toBeNull();
    expect(imapSyncs).toEqual([]);
    const channels = backend.channels();
    expect(channels).toContain("otter:getState");
    expect(channels).toContain("agent:providers");
    expect(channels).toContain("preferences:getUi");
    expect(channels.filter((c) => /^(gmail|imap|outlook|calendar):/.test(c))).toEqual([]);
  });

  it("follows linked Google calendars without starting mail push or IMAP", async () => {
    const { backend } = await boot({ modules: ["calendar"] });
    expect(backend.channels()).toContain("calendar:sync");
    expect(backend.channels()).not.toContain("gmail:listAccounts");
    await until(() => FakeSocket.all.length > 0, "the event stream");
    socket().open();
    await until(() => relayCalls("GET /v1/accounts").length > 0, "the linked calendars");
    socket().event({ type: "mail", email: "live@gmail.test", historyId: "101" });
    socket().event({ type: "calendar", email: "live@gmail.test" });
    await until(() => calls.some((c) => c.path.includes("/calendar/v3/")), "calendar sync");
    expect(calls.filter((c) => c.host === GMAIL)).toEqual([]);
    expect(imapWatch).toBeNull();
    expect(imapSyncs).toEqual([]);
  });
});
