import * as Effect from "effect/Effect";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { accountsSession, AccountsUnavailable } from "./accounts-session.ts";

const url = "https://accounts.example.com/api/auth";
const user = { id: "stable-id", email: "owner@example.com", emailVerified: true };
const session = { id: "parent", expiresAt: "2099-01-01T00:00:00Z" };
const read = () => Effect.runPromise(accountsSession(url, "Bearer test"));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("uses the configured host and returns the verified subject and expiry", async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ user, session, extra: "discarded" }));
  vi.stubGlobal("fetch", send);
  await expect(read()).resolves.toEqual({
    user,
    session: { id: "parent", expiresAt: new Date(session.expiresAt) },
  });
  expect(send).toHaveBeenCalledWith(
    url + "/get-session",
    expect.objectContaining({ redirect: "manual" }),
  );
});

it.each([
  null,
  { user: { ...user, emailVerified: false }, session },
  { user, session: { expiresAt: "bad" } },
  { user, session: { expiresAt: "2001-01-01" } },
])("rejects a missing, unverified, or expired parent", async (raw) => {
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(raw)));
  await expect(read()).resolves.toBeNull();
});

it("preserves the distinction between an outage and an ended session", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", send);
  await expect(read()).rejects.toBeInstanceOf(AccountsUnavailable);
  await expect(read()).resolves.toBeNull();
});

it.each(["headers", "body"])("aborts a session request stalled at the %s", async (stage) => {
  vi.useFakeTimers();
  let active: AbortSignal | undefined;
  vi.stubGlobal("fetch", (_: string, { signal }: { signal: AbortSignal }) => {
    active = signal;
    const stalled = new Promise(() => {});
    return stage === "headers" ? stalled : Promise.resolve({ ok: true, json: () => stalled });
  });
  const result = expect(read()).rejects.toBeInstanceOf(AccountsUnavailable);
  await vi.advanceTimersByTimeAsync(10_001);
  await result;
  expect(active?.aborted).toBe(true);
});
