import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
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
  const first = async () => ({ imap: JSON.stringify(settings) });
  return { DB: { prepare: () => ({ bind: () => ({ first }) }) } } as unknown as Env;
}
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
  vi.useFakeTimers();
  fixture.open.mockReset();
});
afterEach(() => vi.useRealTimers());

it("ends IDLE and closes the socket on a quiet mailbox", async () => {
  const session = client();
  const result = Effect.runPromise(imapCheck(envFor(), row, undefined, false, true));
  await vi.advanceTimersByTimeAsync(20_001);
  await expect(result).resolves.toMatchObject({ messages: [] });
  expect(session.select).toHaveBeenCalledTimes(3);
  expect(session.close).toHaveBeenCalledOnce();
  expect(session.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("stops a pending IDLE read when the account disconnects", async () => {
  const session = client();
  const lifetime = new AbortController();
  const result = expect(
    Effect.runPromise(imapCheck(envFor(), row, undefined, false, true), {
      signal: lifetime.signal,
    }),
  ).rejects.toBeDefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(session.idle).toHaveBeenCalledOnce();
  lifetime.abort();
  await result;
  await vi.advanceTimersByTimeAsync(1);
  expect(session.close).toHaveBeenCalledOnce();
  expect(session.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("closes a stuck connection and marks the check retryable", async () => {
  const session = client();
  session.list.mockReturnValueOnce(Effect.never);
  const result = expect(
    Effect.runPromise(imapCheck(envFor(), row, undefined, false, false)),
  ).rejects.toMatchObject({
    reauthorize: false,
  });
  await vi.advanceTimersByTimeAsync(15_001);
  await result;
  expect(session.close).toHaveBeenCalledOnce();
});

it("skips a final eligibility read if the linked account has changed", async () => {
  const env = envFor({ ...fixture.settings, username: "different" });
  const message = { messageId: "1", folder: "INBOX", uidValidity: 100, inbox: true };
  expect(await Effect.runPromise(imapEligible(env, row, message, "inbox"))).toBe(false);
  expect(fixture.open).not.toHaveBeenCalled();
});

it.each(["dropped", "interrupted"])("closes a socket %s while opening", async (reason) => {
  const { openImap } = await vi.importActual<typeof import("@otter/extension-mail/imap")>(
    "@otter/extension-mail/imap",
  );
  fixture.open.mockImplementationOnce(openImap);
  const close = vi.fn(async () => {});
  fixture.connect.mockImplementationOnce(() => ({
    opened:
      reason === "dropped" ? Promise.reject(new Error("disconnected")) : new Promise(() => {}),
    close,
  }));
  const lifetime = new AbortController();
  const result = Effect.runPromise(imapCheck(envFor(), row, undefined, false, false), {
    signal: lifetime.signal,
  });
  if (reason === "interrupted") {
    await vi.advanceTimersByTimeAsync(1);
    lifetime.abort();
    await expect(result).rejects.toBeDefined();
  } else {
    await expect(result).rejects.toMatchObject({ reauthorize: false });
  }
  expect(close).toHaveBeenCalledOnce();
});

it("asks for sign-in again on IMAP authentication failure", async () => {
  fixture.open.mockReturnValueOnce(Effect.fail(Object.assign(new Error(), { kind: "auth" })));
  await expect(
    Effect.runPromise(imapCheck(envFor(), row, undefined, false, false)),
  ).rejects.toMatchObject({
    reauthorize: true,
  });
});
