import { mockHttp } from "@otter/core/testing";
import * as Effect from "effect/Effect";
import { SignInCancelledError } from "@otter/core";
import { accountStore, setTestHost, type Platform } from "@otter/core/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { webGoogleAuth, webMicrosoftAuth } from "./mail-oauth";
import type { Page } from "./platform";
import { SIGN_IN_CANCELLED } from "./protocol";

const email = "mail@example.test";
const result = {
  email,
  name: "Owner",
  picture: "https://image.test/avatar",
  sealed: "original",
  accessToken: "access",
  expiresIn: 3600,
  granted: ["calendar"],
};
const relayUrl = "https://relay.example.test";

function setup() {
  const saved = new Map<string, string>();
  const request = vi.fn().mockResolvedValue(result);
  const files = {
    read: async (name: string) =>
      saved.has(name) ? new TextEncoder().encode(saved.get(name)) : null,
    write: async (name: string, data: string) => {
      saved.set(name, data);
    },
  } as unknown as Platform["files"];
  const host = { page: { request } as unknown as Page, relayUrl };
  const broadcast = vi.fn();
  setTestHost({ files, broadcast, log: vi.fn() } as unknown as Platform);
  const fetch = vi.fn();
  mockHttp(fetch);
  return { host, saved, request, fetch, broadcast };
}

afterEach(() => vi.unstubAllGlobals());

describe.each(["gmail", "outlook"])("web %s", (provider) => {
  const authFor = provider === "gmail" ? webGoogleAuth : webMicrosoftAuth;
  const file = provider === "gmail" ? "google-tokens.json" : "microsoft-tokens.json";
  const requestKind = provider === "gmail" ? "googleSignIn" : "outlookSignIn";

  it("routes the popup to its originating tab and stores credentials separately", async () => {
    const { host, saved, request } = setup();
    const auth = authFor(host);
    const account = await Effect.runPromise(auth.addAccount(email, ["calendar"], 42));
    expect(request).toHaveBeenCalledWith(
      requestKind,
      { loginHint: email, services: ["calendar"] },
      42,
    );
    expect(account).toMatchObject({ email, name: "Owner", granted: ["calendar"] });
    expect(account).not.toHaveProperty("sealed");
    expect(account).not.toHaveProperty("accessToken");
    expect(saved.get("accounts.json") ?? "").not.toContain("accessToken");
    expect(JSON.parse(saved.get(file)!)[email]).toMatchObject({
      sealed: "original",
      accessToken: "access",
    });
  });

  it("does not restore unreadable credentials after replacing and removing a sign-in", async () => {
    const { host, saved } = setup();
    saved.set(file, JSON.stringify({ [email]: { format: 3 }, other: { format: 2 } }));
    const auth = authFor(host);
    await Effect.runPromise(auth.load());
    expect(auth.isSignedIn(email)).toBe(false);
    await Effect.runPromise(auth.addAccount(email));
    await Effect.runPromise(auth.removeTokens(email));
    expect(JSON.parse(saved.get(file)!)).toEqual({ other: { format: 2 } });
  });

  it("keeps an installed sign-in and persists only the provider's refresh format", async () => {
    const { host, saved, fetch } = setup();
    saved.set(
      file,
      JSON.stringify({
        newer: { format: 2 },
        [email]: {
          future: 1,
          sealed: "old",
          accessToken: "installed",
          expiresAt: Date.now() + 3600_000,
        },
      }),
    );
    const auth = authFor(host);
    await Effect.runPromise(auth.load());
    expect(await Effect.runPromise(auth.getAccessToken(email))).toBe("installed");
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(
      Response.json({
        accessToken: "updated",
        idToken: "identity",
        expiresIn: 3600,
        ...(provider === "outlook" ? { sealed: "rotated" } : {}),
      }),
    );
    expect(await Effect.runPromise(auth.getIdToken(email))).toBe("identity");
    expect(fetch).toHaveBeenCalledWith(
      relayUrl + "/v1/" + provider + "/token",
      expect.objectContaining({
        credentials: "include",
        body: JSON.stringify({ sealed: "old" }),
      }),
    );
    expect(JSON.parse(saved.get(file)!).newer).toEqual({ format: 2 });
    expect(JSON.parse(saved.get(file)!)[email]).toEqual({
      sealed: provider === "outlook" ? "rotated" : "old",
      future: 1,
      accessToken: "updated",
      expiresAt: expect.any(Number),
    });
  });

  it("rejects a late popup response after a restart without writing the old identity", async () => {
    const { host, saved, request } = setup();
    const auth = authFor(host);
    request.mockImplementationOnce(async () => {
      setTestHost({} as Platform);
      return result;
    });
    await expect(Effect.runPromise(auth.addAccount())).rejects.toThrow("Otter account changed");
    expect(saved.size).toBe(0);
    expect(auth.isSignedIn(email)).toBe(false);
  });

  it("drops a popup for a mailbox removed during authorization", async () => {
    const { host, saved, request } = setup();
    const auth = authFor(host);
    await Effect.runPromise(accountStore.addAccount({ id: email, email, name: "Old" }));
    request.mockImplementationOnce(async () => {
      await Effect.runPromise(accountStore.removeAccount(email));
      return result;
    });
    await expect(Effect.runPromise(auth.addAccount())).rejects.toThrow();
    expect(saved.has(file)).toBe(false);
    expect(await Effect.runPromise(accountStore.getAccount(email))).toBeNull();
  });

  it("does not suppress popup cancellation", async () => {
    const { host, request, saved } = setup();
    request.mockRejectedValueOnce(new Error(SIGN_IN_CANCELLED));
    await expect(Effect.runPromise(authFor(host).addAccount())).rejects.toThrow(
      SignInCancelledError,
    );
    expect(saved.size).toBe(0);
  });

  it("discards a 410 from an older sign-in without revoking a replacement", async () => {
    const { host, fetch, broadcast, request } = setup();
    const auth = authFor(host);
    await Effect.runPromise(auth.addAccount(email));
    fetch.mockImplementationOnce(async () => {
      request.mockResolvedValueOnce({ ...result, sealed: "replacement", accessToken: "second" });
      await Effect.runPromise(auth.addAccount(email));
      return new Response(null, { status: 410 });
    });
    await expect(Effect.runPromise(auth.getIdToken(email))).rejects.toThrow("Signed out");
    expect(await Effect.runPromise(auth.getAccessToken(email))).toBe("second");
    expect(broadcast).not.toHaveBeenCalled();
  });
});

it("keeps the previous Outlook sign-in if a refresh omitted the rotated grant", async () => {
  const { host, fetch } = setup();
  const auth = webMicrosoftAuth(host);
  await Effect.runPromise(auth.addAccount(email));
  fetch.mockResolvedValueOnce(Response.json({ accessToken: "incomplete", expiresIn: 3600 }));
  await expect(Effect.runPromise(auth.getIdToken(email))).rejects.toThrow(
    "did not return a refresh token",
  );
  expect(await Effect.runPromise(auth.getAccessToken(email))).toBe("access");
});
