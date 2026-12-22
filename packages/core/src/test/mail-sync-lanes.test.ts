import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { tellGraph } from "@otter/runtime/connections/graph";
import { setPlatform, type Platform } from "@otter/runtime/platform";
import * as reports from "@otter/shared/error-reports";
import { gate } from "@otter/runtime/testing";
import { getProfile } from "@otter/extension-mail/core/providers/gmail/history";
import { takeQuota } from "@otter/extension-mail/core/providers/gmail/quota";
import { submitGmail } from "@otter/extension-mail/core/providers/gmail/request";
import { openMailSync, pauseMailbox, syncAccount } from "@otter/extension-mail/core/sync/mail-sync";

const id = "me@example.test";
let backfill: () => Effect.Effect<unknown, Error>;
let pending: boolean;
let database: DatabaseSync;
let shutdown: () => Promise<void>;
const calls: string[] = [];
const provider = {
  kind: "gmail",
  sync: () => Effect.void,
  needsBackfill: () => pending,
  backfill: () => {
    pending = false;
    return backfill();
  },
  describeError: String,
  errorKind: () => null,
};
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => provider,
  findProvider: () => provider,
  isSignedIn: () => true,
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  calls.length = 0;
  pending = true;
  provider.kind = "gmail";
  database = new DatabaseSync(":memory:");
  const auth = { getAccessToken: async () => "token" };
  setPlatform({
    asyncContext: () => ({
      get: () => undefined,
      run: (_value: unknown, fn: () => unknown) => fn(),
    }),
    database: () => database,
    google: auth,
    microsoft: auth,
    broadcast: vi.fn(),
    setUnreadCount: vi.fn(),
    log: vi.fn(),
  } as unknown as Platform);
  const close = openMailSync();
  shutdown = () => Effect.runPromise(close);
});

afterEach(async () => {
  await shutdown();
  database.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reports sync and backfill timing with the provider and full-sync flag", async () => {
  const timing = vi.spyOn(reports, "measure");
  try {
    const started = gate();
    backfill = () => Effect.sync(started.resolve);
    syncAccount(id);
    await started.promise;
    for (const name of ["gmail sync", "gmail backfill"]) {
      expect(timing).toHaveBeenCalledWith(name, "mail.sync", expect.any(Function), {
        provider: "gmail",
        full: true,
      });
    }
  } finally {
    timing.mockRestore();
  }
});

it("lets a Gmail send spend the reserve before a queued backfill without async context", async () => {
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(new URL(url).pathname.split("/me/")[1]!);
    return Response.json({ id: "sent" });
  });
  await Effect.runPromise(takeQuota(id, 600));
  const queued = gate();
  backfill = () =>
    Effect.gen(function* () {
      queued.resolve();
      yield* getProfile(id);
    });
  syncAccount(id);
  await queued.promise;
  await vi.advanceTimersByTimeAsync(0);
  const sending = Effect.runPromise(
    submitGmail(id, "/messages/send", { method: "POST", body: { raw: "mail" } }),
  );
  await vi.advanceTimersByTimeAsync(1500);
  expect(calls).toEqual(["messages/send"]);
  expect(await sending).toBe("sent");
  await vi.advanceTimersByTimeAsync(3200);
  expect(calls).toEqual(["messages/send", "profile"]);
});

it("lets a foreground Graph request pass a queued backfill without async context", async () => {
  const full = gate();
  const release = gate();
  provider.kind = "outlook";
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname.split("/me/")[1]!;
    calls.push(path);
    if (calls.length === 3) full.resolve();
    if (path === "background") await release.promise;
    return Response.json({});
  });
  backfill = () =>
    Effect.all(
      Array.from({ length: 4 }, () => tellGraph(id, "/me/background")),
      { concurrency: "unbounded" },
    );
  syncAccount(id);
  await full.promise;
  const foreground = Effect.runPromise(tellGraph(id, "/me/foreground"));
  await vi.advanceTimersByTimeAsync(0);
  release.resolve();
  await foreground;
  expect(calls.slice(0, 4)).toEqual(["background", "background", "background", "foreground"]);
});

it("interrupts a Graph backfill when Mail is turned off and waits for cleanup on shutdown", async () => {
  const started = gate();
  const cleaning = gate();
  const release = gate();
  provider.kind = "outlook";
  const aborted = vi.fn();
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    started.resolve();
    return new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => {
        aborted();
        reject(init.signal!.reason);
      });
    });
  });
  backfill = () =>
    tellGraph(id, "/me/background").pipe(
      Effect.ensuring(
        Effect.promise(() => {
          cleaning.resolve();
          return release.promise;
        }),
      ),
    );
  syncAccount(id);
  await started.promise;
  pauseMailbox(id);
  await cleaning.promise;
  const closed = vi.fn();
  const stopping = shutdown().then(closed);
  await vi.advanceTimersByTimeAsync(0);
  release.resolve();
  expect(closed).not.toHaveBeenCalled();
  await stopping;
  expect(aborted).toHaveBeenCalledOnce();
});
