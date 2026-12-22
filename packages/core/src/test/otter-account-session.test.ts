import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { platform, setPlatform, type Platform } from "@otter/runtime/platform";
import {
  clearOtterSession,
  deleteOtterAccount,
  followMe,
  forgetSession,
  getOtterAccountFlags,
  getOtterUser,
  getSessionToken,
  relayRequest,
  loadOtterAccount,
  signInWithSession,
} from "@otter/runtime/identity/otter-account";
import { retryPhoneSignOuts } from "@otter/runtime/identity/phone-sign-out";
import { drainWrites } from "@otter/runtime/writes";
import { answering, gate } from "@otter/runtime/testing";

let database: DatabaseSync;
const saved = new Map<string, string>();
const user = {
  id: "canonical-otter-id",
  email: "account@example.com",
  name: "Otter User",
  picture: null,
};
beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  saved.clear();
  setPlatform({
    database: () => database,
    relayUrl: "https://relay.mail.test",
    log: vi.fn(),
    relaySession: "bearer",
    secrets: {
      get: async (name: string) => saved.get(name) ?? null,
      set: async (name: string, value: string) => {
        saved.set(name, value);
      },
      delete: async (name: string) => {
        saved.delete(name);
      },
    },
  } as unknown as Platform);
  await Effect.runPromise(clearOtterSession());
});
afterEach(() => {
  database.close();
  forgetSession();
  vi.unstubAllGlobals();
});

it("validates and stores a shared account credential before publishing its identity", async () => {
  const fetcher = vi.fn(async () => Response.json({ user }));
  vi.stubGlobal("fetch", fetcher);
  expect(await Effect.runPromise(signInWithSession("native-suite-token"))).toEqual(user);
  expect(fetcher).toHaveBeenCalledWith(
    "https://relay.mail.test/v1/me",
    expect.objectContaining({ headers: { Authorization: "Bearer native-suite-token" } }),
  );
  expect(getOtterUser()?.id).toBe(user.id);
  expect(JSON.parse(saved.get("otter-session")!)).toEqual({ token: "native-suite-token", user });
  await Effect.runPromise(clearOtterSession());
  expect(getOtterUser()).toBeNull();
  expect(saved.has("otter-session")).toBe(false);
});

it("does not adopt a credential refused by the relay", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Unauthenticated" }, { status: 401 })),
  );
  await expect(Effect.runPromise(signInWithSession("invalid-token"))).rejects.toMatchObject({
    status: 401,
  });
  expect(getOtterUser()).toBeNull();
  expect(saved.size).toBe(0);
});

it("keeps the active user's identity when refreshing flags", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ user }));
  const active = await Effect.runPromise(signInWithSession("current"));
  await Effect.runPromise(followMe({ user: { ...user }, pushTopic: "", flags: { lab: true } }));
  expect(getOtterUser()).toBe(active);
  expect(getOtterAccountFlags().flags).toEqual({ lab: true });
  await Effect.runPromise(
    followMe({ user: { ...user, id: "other" }, pushTopic: "", flags: { lab: false } }),
  );
  expect(getOtterUser()).toBe(active);
  expect(JSON.parse(saved.get("otter-session")!)).toEqual({
    token: "current",
    user,
    flags: { lab: true },
  });
});

it("finishes local sign-out when the caller leaves during account deletion", async () => {
  const started = gate();
  const finish = gate();
  vi.stubGlobal("fetch", async (url: string) => {
    if (String(url).endsWith("/v1/me")) return Response.json({ user });
    started.resolve();
    await finish.promise;
    return Response.json({ success: true });
  });
  await Effect.runPromise(signInWithSession("current"));
  const controller = new AbortController();
  const deleting = Effect.runPromiseExit(deleteOtterAccount(), { signal: controller.signal });
  await started.promise;
  controller.abort();
  await deleting;
  finish.resolve();
  await Effect.runPromise(drainWrites);
  expect(getOtterUser()).toBeNull();
  expect(saved.has("otter-session")).toBe(false);
});

it("keeps recognized flags and entitlements alongside unfamiliar values", async () => {
  saved.set(
    "otter-session",
    JSON.stringify({
      token: "current",
      user,
      flags: { lab: true, future: 1 },
      entitlements: ["drive", null],
    }),
  );
  await Effect.runPromise(loadOtterAccount());
  expect(getOtterAccountFlags().flags.lab).toBe(true);
  expect(getOtterAccountFlags().entitlements.has("drive")).toBe(true);
});

it("ignores an incomplete stored session without claiming the local copy", async () => {
  saved.set("otter-session", JSON.stringify({ token: "incomplete" }));
  const prepare = vi.fn(async () => {});
  await Effect.runPromise(loadOtterAccount(answering(prepare)));
  expect(getOtterUser()).toBeNull();
  expect(prepare).toHaveBeenCalledWith(null);
});

it("doesn't replace a newer login with a delayed credential check", async () => {
  const finish = gate();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementationOnce(async () => {
        await finish.promise;
        return Response.json({ user: { ...user, id: "previous" } });
      })
      .mockImplementationOnce(async () => Response.json({ user })),
  );
  const old = Effect.runPromise(signInWithSession("old"));
  await Effect.runPromise(signInWithSession("new"));
  finish.resolve();
  await expect(old).rejects.toThrow("The Otter account changed.");
  expect(getOtterUser()).toEqual(user);
  expect(JSON.parse(saved.get("otter-session")!)).toEqual({ token: "new", user });
});

const PENDING = "otter-pending-sign-outs";

it("keeps a pending sign-out on its original phone when the backend changes", async () => {
  const started = gate();
  const finish = gate();
  const first = { ...platform(), kind: "mobile" as const };
  setPlatform(first);
  saved.set(PENDING, JSON.stringify(["old-session"]));
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(url);
    started.resolve();
    await finish.promise;
    return new Response(null, { status: 204 });
  });
  const retry = Effect.runPromise(retryPhoneSignOuts());
  await started.promise;
  forgetSession();
  const remove = vi.fn(async () => {});
  setPlatform({
    ...first,
    relayUrl: "https://replacement.test",
    secrets: { ...first.secrets, delete: remove },
  });
  finish.resolve();
  await retry;
  expect(requests).toEqual(["https://relay.mail.test/v1/push/device"]);
  expect(remove).not.toHaveBeenCalled();
  expect(saved.get(PENDING)).toBe(JSON.stringify(["old-session"]));
});

it("removes finished retries while preserving outages and concurrent phone sign-outs", async () => {
  setPlatform({ ...platform(), kind: "mobile" });
  saved.set(PENDING, JSON.stringify(["ended", "busy", "active"]));
  const revoked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const token = new Headers(init.headers).get("Authorization")!.slice(7);
    if (url.endsWith("/sign-out")) {
      revoked.push(token);
      if (token === "ended") return Response.json({}, { status: 401 });
      if (token === "busy") return Response.json({}, { status: 503 });
      saved.set(PENDING, JSON.stringify([...JSON.parse(saved.get(PENDING)!), "new"]));
    }
    return new Response(null, { status: 204 });
  });
  await Effect.runPromise(retryPhoneSignOuts());
  expect(revoked).toEqual(["ended", "busy", "active"]);
  expect(JSON.parse(saved.get(PENDING)!)).toEqual(["busy", "new"]);
});

it("ignores an old 401 while preparing a new session for the same account", async () => {
  const preparing = gate();
  const release = gate();
  const response = gate();
  const expired = gate();
  saved.set("otter-session", JSON.stringify({ token: "previous", user }));
  await Effect.runPromise(
    loadOtterAccount(
      answering(async () => {
        if (getSessionToken() !== "previous") return;
        preparing.resolve();
        await release.promise;
      }),
    ),
  );
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/v1/me")) return Response.json({ user });
    await response.promise;
    expired.resolve();
    return Response.json({}, { status: 401 });
  });
  const old = Effect.runPromise(relayRequest("GET", "/old")).catch((error: unknown) => error);
  const next = Effect.runPromise(signInWithSession("new"));
  await preparing.promise;
  response.resolve();
  await expired.promise;
  await new Promise<void>((resume) => setImmediate(resume));
  release.resolve();
  await next;
  expect(await old).toMatchObject({ status: 401 });
  expect(getSessionToken()).toBe("new");
  expect(JSON.parse(saved.get("otter-session")!).token).toBe("new");
});

it("keeps unfamiliar session and user fields when refreshing flags", async () => {
  const session = {
    token: "current",
    user: { ...user, futureName: "unchanged", signInMethods: ["future"] },
    future: 42,
  };
  saved.set("otter-session", JSON.stringify(session));
  await Effect.runPromise(loadOtterAccount());
  await Effect.runPromise(followMe({ user, pushTopic: "", flags: { lab: true } }));
  expect(JSON.parse(saved.get("otter-session")!)).toEqual({ ...session, flags: { lab: true } });
});
