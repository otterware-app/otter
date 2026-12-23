import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

import { serviceSession } from "@otter/runtime/identity/service-session";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { gate, answering } from "@otter/runtime/testing";

function fixture() {
  let owner: string | null = "a";
  let saved: string | null = null;
  const secrets = {
    get: vi.fn(async () => saved),
    set: vi.fn(async (_key: string, value: string) => {
      saved = value;
    }),
    delete: vi.fn(async () => {
      saved = null;
    }),
  };
  setTestHost({ secrets } as unknown as Platform);
  const grant = (token: string) => ({ token, expiresAt: Date.now() + 3_600_000 });
  const exchange = vi.fn(async () => grant("new"));
  const credentials = serviceSession({
    key: "test",
    signInMessage: "Sign in",
    user: () => (owner ? { id: owner } : null),
    exchange: answering(exchange),
  });
  return {
    exchange,
    grant,
    secrets,
    change: (next: string | null) => {
      owner = next;
    },
    load: (token?: string) => Effect.runPromise(credentials.get(token)),
    clear: () => Effect.runPromise(credentials.clearIfChanged),
    saved: () => (saved ? JSON.parse(saved) : null),
  };
}

describe("sessions granted by the relay", () => {
  it("shares an exchange and renews only the token that was refused", async () => {
    const { load, exchange, grant } = fixture();
    const start = gate(),
      release = gate();
    exchange.mockImplementationOnce(async () => {
      start.resolve();
      await release.promise;
      return grant("first");
    });
    const requests = Promise.all(Array.from({ length: 12 }, () => load()));
    await start.promise;
    release.resolve();
    expect((await requests).map((v) => v.token)).toEqual(Array(12).fill("first"));
    expect(exchange).toHaveBeenCalledOnce();
    await Promise.all([load("first"), load("first")]);
    expect(await load("first")).toMatchObject({ token: "new" });
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  it("a stalled old account cannot hold up or replace the new account", async () => {
    const { load, change, exchange, grant, saved, clear } = fixture();
    const start = gate(),
      release = gate();
    exchange.mockImplementationOnce(async () => {
      start.resolve();
      await release.promise;
      return grant("old");
    });
    const old = load();
    await start.promise;
    change("b");
    await clear();
    expect(await load()).toMatchObject({ token: "new", user: "b" });
    release.resolve();
    await expect(old).rejects.toThrow("Sign in");
    expect(saved()).toMatchObject({ token: "new", user: "b" });
  });

  it("checks the owner after reading the keychain", async () => {
    const { load, change, secrets, exchange } = fixture();
    const a = await load();
    const start = gate(),
      release = gate();
    secrets.get.mockImplementationOnce(async () => {
      start.resolve();
      await release.promise;
      return JSON.stringify(a);
    });
    const old = load();
    await start.promise;
    change(null);
    release.resolve();
    await expect(old).rejects.toThrow("Sign in");
    expect(exchange).toHaveBeenCalledOnce();
  });

  it("discards a session that finished writing after sign-out", async () => {
    const { load, change, secrets, clear, saved } = fixture();
    const start = gate(),
      release = gate();
    const save = secrets.set.getMockImplementation()!;
    secrets.set.mockImplementationOnce(async (key, value) => {
      start.resolve();
      await release.promise;
      await save(key, value);
    });
    const old = load();
    await start.promise;
    change(null);
    const clearing = clear();
    release.resolve();
    await expect(old).rejects.toThrow("Sign in");
    await clearing;
    expect(saved()).toBeNull();
    await expect(load()).rejects.toThrow("Sign in");
  });

  it("recovers from a corrupt session and a failed exchange", async () => {
    const { load, exchange, secrets } = fixture();
    await secrets.set(
      "test",
      JSON.stringify({ user: "a", token: 1, expiresAt: Date.now() + 3_600_000 }),
    );
    exchange.mockRejectedValueOnce(new Error("offline"));
    await expect(load()).rejects.toThrow("offline");
    expect(await load()).toMatchObject({ user: "a", token: "new" });
    expect(exchange).toHaveBeenCalledTimes(2);
  });
});
