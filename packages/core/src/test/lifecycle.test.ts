import * as Fiber from "effect/Fiber";
import { oauthTokens } from "@otter/runtime/connections/oauth-tokens";
import { mailboxPrincipal, type ImapSettings } from "@otter/contracts/mail";
import type { MailAccount } from "@otter/contracts/mail-model";
import { ProviderRefused, BackendStopped } from "@otter/contracts/failures";
import { reconfigureMailbox } from "@otter/runtime/connections/account-store";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { testClock, gate as makeGate } from "@otter/runtime/testing";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { openTestBackend } from "../testing.ts";
import { reportFailure } from "@otter/runtime/support/operation-errors";
import * as Cause from "effect/Cause";
import { attempt } from "@otter/runtime/effects";
import { background, BackendScope } from "@otter/runtime/background";
import { type Platform, type SqlDatabase } from "@otter/runtime/platform";
import { testHost } from "@otter/runtime/test-host";
import { withinBudget, writesUnderway } from "@otter/runtime/writes";
import { getOtterUser, SESSION_SECRET } from "@otter/runtime/identity/otter-account";
import { readSettings, changeSettings } from "@otter/runtime/preferences/settings-store";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const release of cleanup.splice(0).toReversed()) await release();
});

function fixture() {
  const database = new DatabaseSync(":memory:");
  cleanup.push(() => database.close());
  const resume = new Set<() => void>();
  const broadcast = vi.fn();
  const host = {
    database: () => database as unknown as SqlDatabase,
    kind: "desktop",
    google: { load: () => Effect.void },
    relaySession: "bearer",
    files: { read: async () => null, write: async () => {}, list: async () => [] },
    secrets: { get: async () => null },
    log: vi.fn(),
    broadcast,
    onResume(listener: () => void) {
      resume.add(listener);
      return () => resume.delete(listener);
    },
  } as unknown as Platform;
  return { host, database, resume, broadcast };
}

async function startCore(...args: Parameters<typeof openTestBackend>) {
  const { core, registry, scope, runtime } = await openTestBackend(...args);
  let closed = false;
  return {
    ...core,
    async invoke(channel: string, params?: unknown, origin?: number) {
      if (closed) throw new BackendStopped();
      const exit = await runtime.runPromiseExit(
        registry.request(channel, params, origin).pipe(Effect.provideService(BackendScope, scope)),
      );
      if (exit._tag === "Success") return exit.value;
      if (closed && Cause.hasInterruptsOnly(exit.cause)) throw new BackendStopped();
      const error = Cause.squash(exit.cause);
      reportFailure(channel, params, error);
      throw error;
    },
    shutdown: () => {
      closed = true;
      return core.shutdown();
    },
  };
}

async function own(starting: ReturnType<typeof startCore>) {
  const core = await starting;
  cleanup.push(core.shutdown);
  return core;
}

it("releases a failed startup and keeps two simultaneous backends independent", async () => {
  const first = fixture();
  const second = fixture();
  first.host.google.load = () => Effect.fail(new Error("Cannot open the keychain"));
  await expect(startCore(first.host)).rejects.toThrow("Cannot open the keychain");
  expect(() => testHost()).toThrow("not running");
  const live = await own(startCore(second.host, [], { modules: [] }));
  first.host.google.load = () => Effect.void;
  const other = await own(startCore(first.host, [], { modules: [] }));
  const read = (backend: typeof live) =>
    backend.invoke("settings:get").then((result) => result as { syncIntervalSeconds: number });
  await Promise.all([
    live.invoke("settings:set", { syncIntervalSeconds: 10 }),
    other.invoke("settings:set", { syncIntervalSeconds: 20 }),
  ]);
  expect((await read(live)).syncIntervalSeconds).toBe(10);
  expect((await read(other)).syncIntervalSeconds).toBe(20);
  expect(first.broadcast).toHaveBeenCalledWith(
    "settings:changed",
    expect.objectContaining({ syncIntervalSeconds: 20 }),
  );
  expect(second.broadcast).toHaveBeenCalledWith(
    "settings:changed",
    expect.objectContaining({ syncIntervalSeconds: 10 }),
  );
  await other.shutdown();
  expect((await read(live)).syncIntervalSeconds).toBe(10);
  expect(live.channels()).toContain("otter:getState");
  expect(live.channels()).not.toContain("gmail:listAccounts");
});

it("restores the account before mail adapters load local mailboxes", async () => {
  const { host } = fixture();
  const restored = { id: "local", email: "demo@example.test", name: "Demo" };
  host.secrets.get = async (key) =>
    key === SESSION_SECRET ? JSON.stringify({ token: "fixture", user: restored }) : null;
  let owner: string | undefined;
  host.google.load = () =>
    Effect.sync(() => {
      owner = getOtterUser()?.id;
    });
  await own(startCore(host));
  expect(owner).toBe(restored.id);
});

const migrated = (database: DatabaseSync) =>
  database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'account_migrations'").get() !==
  undefined;

it("owns its extensions, operation table, timers, subscriptions and database for exactly one lifetime", async () => {
  const time = await testClock();
  cleanup.push(time.close);
  const first = fixture();
  const second = fixture();
  const disposed = vi.fn();
  const live = await own(
    startCore(
      first.host,
      [
        {
          manifest: {
            id: "example",
            name: "Example",
            apiVersion: 1,
            contributes: {},
            description: "",
            dataUse: "",
          },
          operations: { "example:origin": (_params, origin) => Effect.succeed(origin) },
          activate: () =>
            Effect.addFinalizer(() =>
              Effect.sync(() => {
                disposed();
              }),
            ),
        },
      ],
      { context: time.context },
    ),
  );
  expect(await live.invoke("example:origin", null, 37)).toBe(37);
  expect(migrated(first.database)).toBe(true);
  await time.adjust(200);
  expect(first.resume.size).toBe(1);
  await Effect.runPromise(changeSettings({ syncIntervalSeconds: 10 }));
  expect(first.broadcast).toHaveBeenCalledWith("settings:changed", expect.anything());
  await live.shutdown();
  await live.shutdown();
  expect(disposed).toHaveBeenCalledOnce();
  expect(first.resume.size).toBe(0);
  expect(live.channels()).toEqual([]);
  expect(time.pending()).toBe(0);
  const reopened = await own(startCore(second.host, [], { modules: [] }));
  expect(migrated(second.database)).toBe(true);
  await expect(live.invoke("settings:get")).rejects.toThrow("stopped");
  expect(reopened.channels()).not.toContain("example:origin");
  await Effect.runPromise(changeSettings({ syncIntervalSeconds: 20 }));
  expect(second.broadcast.mock.calls.filter(([name]) => name === "settings:changed")).toHaveLength(
    1,
  );
});

it("drains accepted writes before releasing the platform", async () => {
  const { host } = fixture();
  const live = await own(startCore(host, [], { modules: [] }));
  let done!: () => void;
  const response = new Promise<void>((resolve) => {
    done = resolve;
  });
  const waiting = Effect.runPromise(
    withinBudget(
      attempt(() => response),
      vi.fn(),
    ),
  );
  const closing = live.shutdown();
  await Promise.resolve();
  expect(writesUnderway()).toBe(true);
  expect(testHost()).toBe(host);
  done();
  await Promise.all([closing, waiting]);
  expect(writesUnderway()).toBe(false);
  expect(() => testHost()).toThrow("not running");
});

it("stops work launched by a completed request before releasing the host", async () => {
  const { host } = fixture();
  const started = makeGate();
  const stopped = vi.fn();
  const live = await own(
    startCore(host, [], {
      modules: [],
      operations: {
        "test:refresh": () =>
          background(
            "Refresh",
            Effect.gen(function* () {
              started.resolve();
              yield* Effect.never;
            }).pipe(Effect.ensuring(Effect.sync(() => stopped(testHost())))),
          ),
      },
    }),
  );
  await live.invoke("test:refresh");
  await started.promise;
  expect(stopped).not.toHaveBeenCalled();
  await live.shutdown();
  expect(stopped).toHaveBeenCalledWith(host);
  expect(stopped).toHaveBeenCalledTimes(1);
});

it("answers requests that shutdown interrupts as stopped and reports every other failure", async () => {
  const { host } = fixture();
  const running = makeGate();
  const accepted = makeGate();
  const late = vi.fn();
  const live = await own(
    startCore(host, [], {
      modules: [],
      operations: {
        "test:wait": () => Effect.andThen(Effect.sync(running.resolve), Effect.never),
        "test:cleanup": () =>
          Effect.never.pipe(Effect.ensuring(Effect.die(new Error("Cleanup failed")))),
        "test:send": () =>
          withinBudget(
            attempt(() => accepted.promise.then(() => "sent")),
            late,
          ),
        "test:interrupt": () => Effect.interrupt,
      },
    }),
  );
  const failures = () =>
    vi
      .mocked(host.log)
      .mock.calls.filter(([level, scope]) => level === "error" && scope === "handlers")
      .map(([, , message]) => message);

  await expect(live.invoke("test:interrupt")).rejects.toThrow(
    "All fibers interrupted without error",
  );
  expect(failures()).toEqual(["test:interrupt failed"]);

  const waiting = live.invoke("test:wait");
  const failingCleanup = live.invoke("test:cleanup");
  const sending = live.invoke("test:send");
  cleanup.push(accepted.resolve);
  await running.promise;
  expect(writesUnderway()).toBe(true);
  const closing = live.shutdown();
  await expect(waiting).rejects.toThrow("Otter's backend has stopped.");
  await expect(failingCleanup).rejects.toThrow("Cleanup failed");
  await expect(sending).rejects.toThrow("Otter's backend has stopped.");
  expect(testHost()).toBe(host);
  accepted.resolve();
  await closing;
  expect(late).toHaveBeenCalledWith(expect.objectContaining({ _tag: "Success", value: "sent" }));
  expect(failures()).toEqual(["test:interrupt failed", "test:cleanup failed"]);
});

it("reloads local state when the same host object opens a new backend", async () => {
  const { host } = fixture();
  const live = await own(startCore(host, [], { modules: [] }));
  const original = await Effect.runPromise(readSettings);
  const value = !original.usageAnalytics;
  await Effect.runPromise(changeSettings({ usageAnalytics: value }));
  expect((await Effect.runPromise(readSettings)).usageAnalytics).toBe(value);
  await live.shutdown();
  await own(startCore(host, [], { modules: [] }));
  expect(await Effect.runPromise(readSettings)).toEqual(original);
});

it("drains a preference commit in its original host before closing", async () => {
  const first = fixture();
  const second = fixture();
  const writing = makeGate();
  const finish = makeGate();
  first.host.files.write = async (name) => {
    if (name === "ui-preferences.json") {
      writing.resolve();
      await finish.promise;
    }
  };
  const live = await own(startCore(first.host, [], { modules: [] }));
  const saving = live.invoke("preferences:setUi", { key: "otter:contrast", value: "more" });
  await writing.promise;
  const closing = live.shutdown();
  const release = vi.fn();
  void closing.then(release);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  const finishedEarly = release.mock.calls.length;
  finish.resolve();
  await Promise.all([saving.catch(() => undefined), closing]);
  expect(finishedEarly).toBe(0);
  expect(first.broadcast).toHaveBeenCalledWith("preferences:uiChanged", {
    "otter:contrast": "more",
  });
  const next = await own(startCore(second.host, [], { modules: [] }));
  expect(await next.invoke("preferences:getUi")).toEqual({});
  expect(second.broadcast).not.toHaveBeenCalledWith("preferences:uiChanged", expect.anything());
});

it("validates the entire writable settings patch before applying it", async () => {
  const { host } = fixture();
  const live = await own(startCore(host, [], { modules: [] }));
  const before = await live.invoke("settings:get");
  for (const invalid of [
    { usageAnalytics: null },
    { autoTranslate: true },
    { readLanguages: ["fr"] },
    { notificationsMode: "never" },
    { calendarMenuBarHours: 25 },
    { syncIntervalSeconds: -1 },
    { launchAtLogin: false, calendarReminders: 0 },
  ]) {
    await expect(live.invoke("settings:set", invalid)).rejects.toThrow("Invalid");
  }
  expect(await live.invoke("settings:get")).toEqual(before);
  expect(
    await live.invoke("settings:set", {
      syncIntervalSeconds: 1000000,
      usageAnalytics: false,
      calendarMenuBar: undefined,
    }),
  ).toMatchObject({ syncIntervalSeconds: 86400, usageAnalytics: false, calendarMenuBar: true });
});

it("never rolls back a late calendar edit into a new backend", async () => {
  const { changeEvent } = await import("@otter/extension-calendar/core/edits");
  const { getEvent, putEvent } = await import("@otter/extension-calendar/core/calendar-store");
  const account = "demo@otter.example";
  const calendar: MailAccount = {
    id: account,
    email: account,
    name: "Demo",
    services: ["calendar"],
  };
  const first = fixture();
  const second = fixture();
  for (const { host } of [first, second]) {
    host.files.read = async (path) =>
      path === "accounts.json" ? new TextEncoder().encode(JSON.stringify([calendar])) : null;
    host.google.isSignedIn = (id) => id === account;
  }
  const live = await own(startCore(first.host, [], { modules: ["calendar"] }));
  const original = {
    id: "shared-id",
    title: "First calendar",
    start: "2026-03-02T09:00:00Z",
    end: "2026-03-02T10:00:00Z",
    allDay: false,
    status: "confirmed" as const,
    organizer: null,
    location: null,
    description: null,
    attendees: [],
    response: null,
    meetingLink: null,
    htmlLink: null,
    recurring: false,
    seriesId: null,
    reminders: null,
  };
  Effect.runSync(putEvent(account, "primary", original));
  const finish = makeGate();
  const changing = Effect.runPromise(
    changeEvent(
      { accountId: account, calendarId: "primary", eventId: original.id },
      () => null,
      () =>
        Effect.andThen(
          Effect.promise(() => finish.promise),
          Effect.fail(new ProviderRefused({ message: "Update refused" })),
        ),
    ),
  );
  expect(Effect.runSync(getEvent(account, "primary", original.id))).toBeNull();
  await live.shutdown();
  await own(startCore(second.host, [], { modules: ["calendar"] }));
  const replacement = { ...original, title: "New calendar" };
  Effect.runSync(putEvent(account, "primary", replacement));
  second.broadcast.mockClear();
  finish.resolve();
  await expect(changing).rejects.toThrow("Update refused");
  expect(Effect.runSync(getEvent(account, "primary", original.id))).toEqual(replacement);
  expect(second.broadcast).not.toHaveBeenCalledWith("calendar:changed", expect.anything());
});

it("cancels the host's outstanding sign-ins exactly once on shutdown", async () => {
  const { host } = fixture();
  const google = vi.fn();
  const microsoft = vi.fn();
  host.google.cancelSignIn = google;
  host.microsoft = { cancelSignIn: microsoft } as unknown as Platform["microsoft"];
  const live = await own(startCore(host, [], { modules: [] }));
  await Promise.all([live.shutdown(), live.shutdown()]);
  expect(google).toHaveBeenCalledOnce();
  expect(microsoft).toHaveBeenCalledOnce();
});

it("checks the originating account copy and IMAP mailbox before accepting composer writes", async () => {
  const { host } = fixture();
  const imap: ImapSettings = {
    username: "Robin",
    imap: { host: "imap.example.test", port: 993, security: "tls" },
    smtp: { host: "smtp.example.test", port: 465, security: "tls" },
  };
  const id = "shared@example.test";
  const mailbox = { id, email: id, name: "Shared", provider: "imap", imap };
  host.files.read = async (path) =>
    path === "accounts.json" ? new TextEncoder().encode(JSON.stringify([mailbox])) : null;
  const live = await own(startCore(host, [], { modules: ["mail"] }));
  bindAccountEvents("current");
  const payload = {
    accountId: id,
    sessionKey: "composer",
    owner: "current",
    to: "demo@example.test",
    subject: "Review",
    body: "Test",
    scheduledAt: Date.now() + 60_000,
  };
  const principal = mailboxPrincipal({ id, imap: { ...imap, username: "previous" } });
  for (const op of ["saveDraft", "deleteDraft", "sendMessage", "scheduleMessage"]) {
    for (const owner of [null, "previous"]) {
      await expect(live.invoke("gmail:" + op, { ...payload, owner })).rejects.toThrow(
        "The Otter account changed",
      );
    }
    await expect(live.invoke("gmail:" + op, { ...payload, principal })).rejects.toThrow(
      "The mailbox changed",
    );
    await Effect.runPromise(
      reconfigureMailbox(
        id,
        Effect.promise(async () => {
          await expect(
            live.invoke("gmail:" + op, { ...payload, principal: mailboxPrincipal(mailbox) }),
          ).rejects.toThrow("being reconfigured");
        }),
      ),
    );
  }
});

it("keeps the reporting ID scoped to one installation after a backend restart", async () => {
  for (const reportId of ["profile-one", "profile-two"]) {
    const { host } = fixture();
    host.files.read = async (name) =>
      name === "error-reports.json" ? new TextEncoder().encode(JSON.stringify({ reportId })) : null;
    const live = await own(startCore(host, [], { modules: [] }));
    expect(await live.invoke("errorReports:config")).toMatchObject({
      reportId,
      user: { id: reportId },
    });
    await live.shutdown();
  }
});

it("retries a failed reporting ID write and shares one successful result", async () => {
  const { host } = fixture();
  const writes: string[] = [];
  host.files.write = async (name, value) => {
    if (name !== "error-reports.json") return;
    writes.push(String(value));
    if (writes.length === 1) throw new Error("storage full");
  };
  const live = await own(startCore(host, [], { modules: [] }));
  await expect(live.invoke("errorReports:config")).rejects.toThrow("storage full");
  const [a, b] = await Promise.all([
    live.invoke("errorReports:config"),
    live.invoke("errorReports:config"),
  ]);
  expect(writes).toHaveLength(2);
  expect(a).toMatchObject(JSON.parse(writes[1]!));
  expect(b).toEqual(a);
});

it("never creates a reporting ID on a replacement host after a delayed lookup", async () => {
  const first = fixture();
  const second = fixture();
  const started = makeGate();
  const release = makeGate();
  first.host.files.read = async (name) => {
    if (name === "error-reports.json") {
      started.resolve();
      await release.promise;
    }
    return null;
  };
  const writes: string[] = [];
  second.host.files.write = async (name) => {
    writes.push(name);
  };
  const live = await own(startCore(first.host, [], { modules: [] }));
  const request = live.invoke("errorReports:config").catch(() => undefined);
  await started.promise;
  await live.shutdown();
  await own(startCore(second.host, [], { modules: [] }));
  release.resolve();
  await request;
  await new Promise<void>((complete) => setImmediate(complete));
  expect(writes).not.toContain("error-reports.json");
});

it("interrupts a pending token refresh when its backend closes", async () => {
  const { host } = fixture();
  const started = makeGate();
  const stopped = vi.fn();
  const write = vi.fn(() => Effect.void);
  const id = "owner@example.test";
  const storage = oauthTokens("gmail", {
    read: () => Effect.succeed(new Map([[id, { accessToken: "expired", expiresAt: 0 }]])),
    write,
    refresh: () =>
      Effect.gen(function* () {
        started.resolve();
        return yield* Effect.never;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            stopped();
          }),
        ),
      ),
  });
  const live = await own(startCore(host, [], { modules: [] }));
  const waiting = live.runFork(storage.auth.getAccessToken(id));
  await started.promise;
  await live.shutdown();
  const exit = await Effect.runPromise(Fiber.await(waiting));
  expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
  expect(stopped).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  await expect(live.runPromise(storage.auth.load())).rejects.toThrow();
});
