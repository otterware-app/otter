import { it } from "@effect/vitest";
import { afterEach, expect, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { accountsSession, AccountsUnavailable } from "./accounts-session.ts";

const url = "https://accounts.example.com/api/auth";
const user = { id: "stable-id", email: "owner@example.com", emailVerified: true };
const session = { id: "parent", expiresAt: "2099-01-01T00:00:00Z" };
const read = accountsSession(url, "Bearer test");

afterEach(() => {
  vi.unstubAllGlobals();
});

it.effect("uses the configured host and returns the verified subject and expiry", () =>
  Effect.gen(function* () {
    const send = vi.fn().mockResolvedValue(Response.json({ user, session, extra: "discarded" }));
    vi.stubGlobal("fetch", send);
    expect(yield* read).toEqual({
      user,
      session: { id: "parent", expiresAt: new Date(session.expiresAt) },
    });
    expect(send).toHaveBeenCalledWith(
      url + "/get-session",
      expect.objectContaining({ redirect: "manual" }),
    );
  }),
);

it.effect.each([
  null,
  { user: { ...user, emailVerified: false }, session },
  { user, session: { expiresAt: "bad" } },
  { user, session: { expiresAt: "2001-01-01" } },
])("rejects a missing, unverified, or expired parent", (raw) =>
  Effect.gen(function* () {
    vi.stubGlobal("fetch", async () => Response.json(raw));
    expect(yield* read).toBeNull();
  }),
);

it.effect("preserves the distinction between an outage and an ended session", () =>
  Effect.gen(function* () {
    const send = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", send);
    expect(yield* Effect.flip(read)).toBeInstanceOf(AccountsUnavailable);
    expect(yield* read).toBeNull();
  }),
);

it.effect.each(["headers", "body"])("aborts a session request stalled at the %s", (stage) =>
  Effect.gen(function* () {
    let active: AbortSignal | undefined;
    vi.stubGlobal("fetch", async (_: string, { signal }: { signal: AbortSignal }) => {
      active = signal;
      const stalled = new Promise(() => {});
      return stage === "headers" ? stalled : { ok: true, json: () => stalled };
    });
    const result = yield* Effect.forkChild(Effect.flip(read));
    yield* TestClock.adjust("10 seconds");
    expect(yield* Fiber.join(result)).toBeInstanceOf(AccountsUnavailable);
    expect(active?.aborted).toBe(true);
  }),
);
