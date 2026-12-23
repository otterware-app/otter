import { it, layer } from "@effect/vitest";
import { beforeEach, expect, vi } from "vite-plus/test";
import * as D1 from "@effect/sql-d1/D1Client";
import { attempt } from "@otter/shared/effects";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { runDb } from "./database.ts";
import type { Env } from "./env.ts";
import { imapCheck, imapEligible } from "./imap-incoming.ts";
import type { Connection } from "./notification-connections.ts";

const fixture = vi.hoisted(() => ({
  settings: {
    username: "test",
    imap: { host: "imap.example.com", port: 993, security: "tls" },
    smtp: { host: "smtp.example.com", port: 465, security: "tls" },
  },
  open: vi.fn(),
  connect: vi.fn(),
}));
vi.mock("cloudflare:sockets", () => ({ connect: fixture.connect }));
vi.mock("@otter/extension-mail/imap", () => ({ openImap: fixture.open }));
vi.mock("./notification-connections.ts", async (original) => ({
  ...(await original<typeof import("./notification-connections.ts")>()),
  credential: () =>
    Effect.succeed({ provider: "imap", settings: fixture.settings, password: "test" }),
}));

function envFor(settings = fixture.settings) {
  const all = async () => ({ results: [{ imap: JSON.stringify(settings) }] });
  return { DB: { prepare: () => ({ bind: () => ({ all }) }) } } as unknown as Env;
}
const env = envFor();
const row = { user_id: "owner", email: "test@example.com", provider: "imap" } as Connection;
function client() {
  const stop = vi.fn(() => Effect.void);
  const session = {
    list: vi.fn(() => Effect.succeed([{ path: "INBOX", selectable: true }])),
    select: vi.fn(() => Effect.succeed({ uidNext: 2, uidValidity: 100 })),
    capabilities: new Set(["IDLE"]),
    idle: vi.fn(() => Effect.succeed({ done: Effect.never, stop })),
    close: vi.fn(),
  };
  fixture.open.mockReturnValue(
    Effect.acquireRelease(Effect.succeed(session), () => Effect.sync(session.close)),
  );
  return { ...session, stop };
}

beforeEach(() => {
  fixture.open.mockReset();
});

const check = (listen = false) => imapCheck(env, row, undefined, false, listen);

layer(D1.layer({ db: env.DB }), { buildPerTest: true })((it) => {
  it.effect("ends IDLE and closes the socket on a quiet mailbox", () =>
    Effect.gen(function* () {
      const session = client();
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      const result = yield* Effect.forkChild(check(true));
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(result)).toMatchObject({ messages: [] });
      expect(session.select).toHaveBeenCalledTimes(3);
      expect(session.close).toHaveBeenCalledOnce();
      expect(session.stop).toHaveBeenCalledOnce();
      expect(clock.stateUnsafe().sleeps).toHaveLength(0);
    }),
  );

  it.effect("closes a stuck connection and marks the check retryable", () =>
    Effect.gen(function* () {
      const session = client();
      session.list.mockReturnValueOnce(Effect.never);
      const result = yield* Effect.forkChild(Effect.flip(check()));
      yield* TestClock.adjust("15 seconds");
      expect(yield* Fiber.join(result)).toMatchObject({ reauthorize: false });
      expect(session.close).toHaveBeenCalledOnce();
    }),
  );

  it.effect("asks for sign-in again on IMAP authentication failure", () =>
    Effect.gen(function* () {
      fixture.open.mockReturnValueOnce(Effect.fail(Object.assign(new Error(), { kind: "auth" })));
      expect(yield* Effect.flip(check())).toMatchObject({ reauthorize: true });
    }),
  );
});

it.effect("skips a final eligibility read if the linked account has changed", () =>
  Effect.gen(function* () {
    const env = envFor({ ...fixture.settings, username: "different" });
    const message = { messageId: "1", folder: "INBOX", uidValidity: 100, inbox: true };
    const eligible = imapEligible(env, row, message, "inbox");
    expect(yield* Effect.provide(eligible, D1.layer({ db: env.DB }))).toBe(false);
    expect(fixture.open).not.toHaveBeenCalled();
  }),
);

const startCheck = Effect.fnUntraced(function* (listen = false) {
  const work = Effect.provideService(check(listen), Clock.Clock, yield* Clock.Clock);
  const lifetime = new AbortController();
  yield* Effect.addFinalizer(() => Effect.sync(() => lifetime.abort()));
  const running = attempt(() => runDb(env, work, { signal: lifetime.signal }));
  const result = yield* Effect.forkChild(Effect.flip(running));
  return { lifetime, failure: Fiber.join(result) };
});

it.effect("stops a pending IDLE read when the account disconnects", () =>
  Effect.gen(function* () {
    const session = client();
    const clock = yield* TestClock.testClockWith(Effect.succeed);
    const { lifetime, failure } = yield* startCheck(true);
    yield* TestClock.adjust(1);
    expect(session.idle).toHaveBeenCalledOnce();
    lifetime.abort();
    expect(yield* failure).toBeDefined();
    expect(session.close).toHaveBeenCalledOnce();
    expect(session.stop).toHaveBeenCalledOnce();
    expect(clock.stateUnsafe().sleeps).toHaveLength(0);
  }),
);

it.effect.each(["dropped", "interrupted"])("closes a socket %s while opening", (reason) =>
  Effect.gen(function* () {
    const { openImap } = yield* Effect.promise(() =>
      vi.importActual<typeof import("@otter/extension-mail/imap")>("@otter/extension-mail/imap"),
    );
    fixture.open.mockImplementationOnce(openImap);
    const close = vi.fn(async () => {});
    fixture.connect.mockImplementationOnce(() => ({
      opened:
        reason === "dropped" ? Promise.reject(new Error("disconnected")) : new Promise(() => {}),
      close,
    }));
    const { lifetime, failure } = yield* startCheck();
    if (reason === "interrupted") {
      yield* TestClock.adjust(1);
      lifetime.abort();
      expect(yield* failure).toBeDefined();
    } else {
      expect(yield* failure).toMatchObject({ reauthorize: false });
    }
    expect(close).toHaveBeenCalledOnce();
  }),
);
