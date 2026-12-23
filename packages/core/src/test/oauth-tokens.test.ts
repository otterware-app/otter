import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  addAccount,
  captureAuthorization,
  getAccount,
  removeAccount,
} from "@otter/runtime/connections/account-store";
import { oauthTokens } from "@otter/runtime/connections/oauth-tokens";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { gate, answering } from "@otter/runtime/testing";

const id = "mail@example.test";
const other = "other@example.test";
const profile = (email: string) => ({ email, name: "Name" });
const grant = (value: string) => ({ accessToken: value, expiresAt: Date.now() + 3600_000 });
type Grant = ReturnType<typeof grant>;
type Refresh = { tokens: Grant; idToken?: string } | null;

function device(provider: "gmail" | "outlook" = "gmail") {
  const writeAccount = vi.fn(async () => {});
  const broadcast = vi.fn();
  setTestHost({
    files: { read: async () => null, write: writeAccount },
    broadcast,
    log: vi.fn(),
  } as unknown as Platform);
  const disk = new Map<string, Grant>();
  const read = vi.fn(async () => new Map(disk));
  const persist = (next: ReadonlyMap<string, Grant>) => {
    disk.clear();
    next.forEach((value, key) => disk.set(key, value));
  };
  const write = vi.fn(async (next: ReadonlyMap<string, Grant>) => persist(next));
  const refresh = vi.fn(async (): Promise<Refresh> => ({
    tokens: grant("fresh"),
    idToken: "identity",
  }));
  const store = oauthTokens<Grant>(provider, {
    read: answering(read),
    write: answering(write),
    refresh: answering(refresh),
  });
  const save = (value: string, email = id) =>
    Effect.runPromise(store.save(profile(email), grant(value), captureAuthorization(email)));
  return {
    save,
    store,
    ...store.auth,
    read,
    disk,
    write,
    writeAccount,
    persist,
    refresh,
    broadcast,
  };
}

describe("OAuth token storage", () => {
  it("retries a failed load without retaining its rejected promise", async () => {
    const host = device();
    host.read.mockRejectedValueOnce(new Error("locked"));
    await expect(Effect.runPromise(host.load())).rejects.toThrow("locked");
    host.disk.set(id, grant("saved"));
    await Promise.all([Effect.runPromise(host.load()), Effect.runPromise(host.load())]);
    expect(host.read).toHaveBeenCalledTimes(2);
    expect(await Effect.runPromise(host.getAccessToken(id))).toBe("saved");
  });

  it("never exposes a failed write and recovers for a later commit", async () => {
    const host = device();
    await host.save("old");
    host.write.mockImplementationOnce(async (next) => {
      host.persist(next);
      throw new Error("storage full");
    });
    await expect(host.save("bad")).rejects.toThrow("storage full");
    expect(host.disk.get(id)?.accessToken).toBe("old");
    expect(await Effect.runPromise(host.getAccessToken(id))).toBe("old");
    await host.save("new");
    expect(await Effect.runPromise(host.getAccessToken(id))).toBe("new");
  });

  it("restores the previous grant if metadata cannot be saved", async () => {
    const host = device();
    await host.save("old");
    host.writeAccount.mockRejectedValueOnce(new Error("metadata failed"));
    await expect(host.save("bad")).rejects.toThrow("metadata failed");
    expect(host.disk.get(id)?.accessToken).toBe("old");
    expect(await Effect.runPromise(host.getAccessToken(id))).toBe("old");
  });

  it("serializes sealing two different accounts without publishing partial state", async () => {
    const host = device();
    const started = gate(),
      release = gate();
    host.write.mockImplementationOnce(async (next) => {
      started.resolve();
      await release.promise;
      host.persist(next);
    });
    const first = host.save("first");
    await started.promise;
    const second = host.save("second", other);
    expect(host.isSignedIn(id)).toBe(false);
    release.resolve();
    await Promise.all([first, second]);
    expect(host.disk.get(id)?.accessToken).toBe("first");
    expect(host.disk.get(other)?.accessToken).toBe("second");
  });

  it("keeps local edits made while a Google grant was being sealed", async () => {
    const host = device();
    await host.save("first");
    const started = gate(),
      release = gate();
    host.write.mockImplementationOnce(async (next) => {
      started.resolve();
      await release.promise;
      host.persist(next);
    });
    const signingIn = host.save("new");
    await started.promise;
    await Effect.runPromise(
      addAccount({ id, ...profile(id), displayName: "Updated", signature: "Best" }),
    );
    release.resolve();
    await expect(signingIn).resolves.toMatchObject({ displayName: "Updated", signature: "Best" });
    expect(await Effect.runPromise(getAccount(id))).toMatchObject({
      displayName: "Updated",
      signature: "Best",
    });
  });

  it("restores the device file if an owner changes during a write", async () => {
    const host = device();
    bindAccountEvents("A");
    host.write.mockImplementationOnce(async (next) => {
      host.persist(next);
      bindAccountEvents("B");
    });
    await expect(host.save("wrong")).rejects.toThrow("Otter account changed");
    expect(host.disk.size).toBe(0);
    expect(host.isSignedIn(id)).toBe(false);
    expect(host.writeAccount).not.toHaveBeenCalled();
  });

  it("drops loaded grants if the host is replaced before the read completes", async () => {
    const host = device();
    const reading = gate(),
      release = gate();
    host.read.mockImplementationOnce(async () => {
      reading.resolve();
      await release.promise;
      return new Map([[id, grant("old")]]);
    });
    const old = Effect.runPromise(host.load());
    await reading.promise;
    setTestHost({} as Platform);
    await Effect.runPromise(host.load());
    release.resolve();
    await expect(old).rejects.toThrow("Signed out");
    expect(host.isSignedIn(id)).toBe(false);
  });

  it("does not re-add a removed mailbox from a previous chooser", async () => {
    const host = device();
    await host.save("first");
    const check = captureAuthorization();
    await Effect.runPromise(removeAccount(id));
    await host.save("replacement");
    await expect(
      Effect.runPromise(host.store.save(profile(id), grant("stale"), check)),
    ).rejects.toThrow();
    expect(await Effect.runPromise(host.getAccessToken(id))).toBe("replacement");
  });
});

describe.each(["gmail", "outlook"] as const)("%s token refresh", (provider) => {
  it("shares one live refresh between callers and never persists ID tokens", async () => {
    const host = device(provider);
    await host.save("initial");
    const [access, identity] = await Promise.all([
      Effect.runPromise(host.getAccessToken(id, { forceRefresh: true })),
      Effect.runPromise(host.getIdToken(id)),
    ]);
    expect(access).toBe("fresh");
    expect(identity).toBe("identity");
    expect(host.refresh).toHaveBeenCalledTimes(1);
    expect(host.disk.get(id)).not.toHaveProperty("idToken");
  });

  it("revokes only a current grant and signals one refresh to the client", async () => {
    const host = device(provider);
    await host.save("old");
    host.refresh.mockResolvedValueOnce(null);
    await expect(Effect.runPromise(host.getIdToken(id))).rejects.toThrow("Signed out");
    expect(host.disk.size).toBe(0);
    expect(host.isSignedIn(id)).toBe(false);
    expect(host.broadcast).toHaveBeenCalledTimes(1);
  });

  it.each([null, { tokens: grant("late") }])(
    "ignores an old refresh after reauthorization (%#)",
    async (response) => {
      const host = device(provider);
      await host.save("old");
      const started = gate(),
        release = gate();
      host.refresh.mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
        return response;
      });
      const previous = Effect.runPromise(host.getAccessToken(id, { forceRefresh: true }));
      await started.promise;
      await host.save("new");
      release.resolve();
      await expect(previous).rejects.toThrow("Signed out");
      expect(await Effect.runPromise(host.getAccessToken(id))).toBe("new");
      expect(host.broadcast).not.toHaveBeenCalled();
    },
  );

  it("does not join a refresh started in a previous session", async () => {
    const host = device(provider);
    await host.save("old");
    bindAccountEvents("A");
    const started = gate(),
      release = gate();
    host.refresh.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return null;
    });
    const previous = Effect.runPromise(host.getAccessToken(id, { forceRefresh: true }));
    await started.promise;
    bindAccountEvents("A");
    await expect(Effect.runPromise(host.getAccessToken(id, { forceRefresh: true }))).resolves.toBe(
      "fresh",
    );
    release.resolve();
    await expect(previous).rejects.toThrow("Otter account changed");
    expect(host.refresh).toHaveBeenCalledTimes(2);
    expect(host.broadcast).not.toHaveBeenCalled();
  });
});
