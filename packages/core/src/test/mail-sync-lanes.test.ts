import { testClock, gate, mockHttp } from "@otter/runtime/testing";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { tellGraph } from "@otter/runtime/connections/graph";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import * as Tracer from "effect/Tracer";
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
  needsBackfill: () => Effect.sync(() => pending),
  backfill: () => {
    pending = false;
    return backfill();
  },
};
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => provider,
  findProvider: () => provider,
  isSignedIn: () => true,
}));

let timer: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  timer = await testClock();
  await timer.adjust(60_000);
  calls.length = 0;
  pending = true;
  provider.kind = "gmail";
  database = new DatabaseSync(":memory:");
  const auth = { getAccessToken: () => Effect.succeed("token") };
  setTestHost({
    database: () => database,
    google: auth,
    microsoft: auth,
    broadcast: vi.fn(),
    setUnreadCount: vi.fn(),
    log: vi.fn(),
  } as unknown as Platform);
  const close = openMailSync();
  shutdown = () => timer.run(close);
});

afterEach(async () => {
  await shutdown();
  database.close();
  vi.unstubAllGlobals();
  await timer.close();
});

it("reports sync and backfill timing with the provider and full-sync flag", async () => {
  const spans: Tracer.Span[] = [];
  const tracer = Tracer.make({
    span(options) {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);
      return span;
    },
  });
  const started = gate();
  backfill = () => Effect.sync(started.resolve);
  await timer.run(syncAccount(id).pipe(Effect.provideService(Tracer.Tracer, tracer)));
  await started.promise;
  for (const name of ["gmail sync", "gmail backfill"]) {
    expect(spans.find((span) => span.name === name)?.attributes).toEqual(
      new Map<string, unknown>([
        ["sentry.op", "mail.sync"],
        ["provider", "gmail"],
        ["full", true],
      ]),
    );
  }
});

it("lets a Gmail send spend the reserve before a queued backfill without async context", async () => {
  mockHttp(async (url: string) => {
    calls.push(new URL(url).pathname.split("/me/")[1]!);
    return Response.json({ id: "sent" });
  });
  await timer.run(takeQuota(id, 600));
  const queued = gate();
  backfill = () =>
    Effect.gen(function* () {
      queued.resolve();
      yield* getProfile(id);
    });
  await timer.run(syncAccount(id));
  await queued.promise;
  await timer.adjust(0);
  const sending = timer.run(
    submitGmail(id, "/messages/send", { method: "POST", body: { raw: "mail" } }),
  );
  await timer.adjust(1500);
  expect(calls).toEqual(["messages/send"]);
  expect(await sending).toBe("sent");
  await timer.adjust(3200);
  expect(calls).toEqual(["messages/send", "profile"]);
});

it("lets a foreground Graph request pass a queued backfill without async context", async () => {
  const full = gate();
  const release = gate();
  provider.kind = "outlook";
  mockHttp(async (url: string) => {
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
  await timer.run(syncAccount(id));
  await full.promise;
  const foreground = timer.run(tellGraph(id, "/me/foreground"));
  await timer.adjust(0);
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
  mockHttp((_url: string, init: RequestInit) => {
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
  await timer.run(syncAccount(id));
  await started.promise;
  const pausing = timer.run(pauseMailbox(id));
  await cleaning.promise;
  const closed = vi.fn();
  const stopping = shutdown().then(closed);
  await timer.adjust(0);
  release.resolve();
  expect(closed).not.toHaveBeenCalled();
  await Promise.all([pausing, stopping]);
  expect(aborted).toHaveBeenCalledOnce();
});
