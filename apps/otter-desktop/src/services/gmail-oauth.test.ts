import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { requestMain, saved, stateDir } = vi.hoisted(() => ({
  requestMain: vi.fn(),
  saved: [] as unknown[],
  stateDir: { path: "" },
}));

vi.mock("../main-link.ts", () => ({ requestMain }));
vi.mock("../backend-protocol.ts", async (original) => ({
  ...(await original<typeof import("../backend-protocol.ts")>()),
  appInfo: () => ({ stateDir: stateDir.path }),
}));
vi.mock("./credentials-store.ts", () => ({
  getCredentials: async () => ({ clientId: "client", clientSecret: "secret" }),
}));
import { setPlatform, type Platform } from "@otter/core/testing";
import type { DemoGmailMailbox } from "@otter/contracts/demo";
import { GMAIL_ACCESS_MISSING_MESSAGE, GOOGLE_UNAVAILABLE_MESSAGE, UserError } from "@otter/core";

import { SECRETS_UNAVAILABLE } from "../backend-protocol.ts";
import { googleAuth } from "./gmail-oauth.ts";

const realFetch = globalThis.fetch;
let grantedScope = "";

beforeEach(async () => {
  stateDir.path = await fs.mkdtemp(path.join(os.tmpdir(), "gmail-oauth-"));
  saved.length = 0;
  setPlatform({
    files: {
      read: async () => null,
      write: async (name: string, value: string) => {
        if (name === "accounts.json") saved.push(...JSON.parse(value));
      },
    },
    broadcast: vi.fn(),
    log: vi.fn(),
  } as unknown as Platform);
  requestMain.mockImplementation(async (kind: string, params: { url?: string; text?: string }) => {
    if (kind === "seal") return params.text;
    if (kind === "openExternal") {
      const consent = new URL(params.url!).searchParams;
      await realFetch(`${consent.get("redirect_uri")}?state=${consent.get("state")}&code=code`);
    }
  });
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
        scope: grantedScope,
      });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/userinfo") {
      return Response.json({ email: "me@example.com", name: "Me" });
    }
    if (url.startsWith("http://127.0.0.1:")) return realFetch(input, init);
    throw new Error(`Unexpected request: ${url}`);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(stateDir.path, { recursive: true, force: true });
});

it("refuses a grant where Gmail access was unticked", async () => {
  grantedScope = "openid email profile https://www.googleapis.com/auth/calendar.events";
  await expect(googleAuth.addAccount("me@example.com")).rejects.toThrow(
    GMAIL_ACCESS_MISSING_MESSAGE,
  );
  expect(saved).toEqual([]);
});

it("adds a mailbox that allowed Gmail, even without the optional permissions", async () => {
  grantedScope = "openid email profile https://mail.google.com/";
  await expect(googleAuth.addAccount("me@example.com")).resolves.toMatchObject({
    id: "me@example.com",
  });
  expect(saved).toHaveLength(1);
});

it("keeps installed grants when the keychain refuses a new Google sign-in", async () => {
  const file = path.join(stateDir.path, "google-tokens.json");
  const original = JSON.stringify({ version: 1, accounts: { "other@example.com": "sealed" } });
  await fs.writeFile(file, original);
  grantedScope = "https://mail.google.com/";
  const request = requestMain.getMockImplementation()!;
  requestMain.mockImplementation(async (kind: string, params: unknown) => {
    if (kind === "unsealMany") return [null];
    if (kind === "seal") throw new Error(SECRETS_UNAVAILABLE);
    return request(kind, params);
  });
  const failed = googleAuth.addAccount("me@example.com");
  await expect(failed).rejects.toThrow(SECRETS_UNAVAILABLE);
  expect(await fs.readFile(file, "utf8")).toBe(original);
  await expect(failed).rejects.toBeInstanceOf(UserError);
  expect(googleAuth.isSignedIn("me@example.com")).toBe(false);
  expect(saved).toEqual([]);
});

it("asks Google only for the services chosen, and adds a calendar-only account", async () => {
  let asked = "";
  requestMain.mockImplementation(async (kind: string, params: { url?: string; text?: string }) => {
    if (kind === "seal") return params.text;
    if (kind === "openExternal") {
      const consent = new URL(params.url!).searchParams;
      asked = consent.get("scope") ?? "";
      await realFetch(`${consent.get("redirect_uri")}?state=${consent.get("state")}&code=code`);
    }
  });
  grantedScope = "openid email profile https://www.googleapis.com/auth/calendar.events";
  await expect(googleAuth.addAccount("me@example.com", ["calendar"])).resolves.toMatchObject({
    id: "me@example.com",
    granted: ["calendar"],
  });
  expect(asked).toContain("https://www.googleapis.com/auth/calendar.events");
  expect(asked).not.toContain("https://mail.google.com/");
  expect(asked).not.toContain("contacts");
});

describe("a refresh while Google's token endpoint is failing", () => {
  const mailbox: DemoGmailMailbox = {
    provider: "gmail",
    email: "me@example.com",
    refreshTokens: { desktop: "refresh" },
  };
  const addDemoAccount = googleAuth.addDemoAccount!;
  let failures: number;
  let tokenCalls: number;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    tokenCalls = 0;
    const fakeFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (String(input) !== "https://oauth2.googleapis.com/token") return fakeFetch(input, init);
      if (tokenCalls++ < failures) {
        return Response.json({ error: "internal_failure" }, { status: 500 });
      }
      return Response.json({ access_token: "access", expires_in: 3600 });
    });
  });

  afterEach(() => vi.useRealTimers());

  it("retries, and keeps the sign-in", async () => {
    failures = 2;
    const added = addDemoAccount(mailbox);
    await vi.advanceTimersByTimeAsync(999);
    expect(tokenCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tokenCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(2999);
    expect(tokenCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(added).resolves.toMatchObject({ id: "me@example.com" });
    expect(tokenCalls).toBe(3);
  });

  it("gives up as Google's trouble, not a lost sign-in", async () => {
    failures = Infinity;
    const added = addDemoAccount(mailbox).then(
      () => new Error("signed in"),
      (e: unknown) => e as Error,
    );
    await vi.runAllTimersAsync();
    const err = await added;
    expect(err.message).toContain(GOOGLE_UNAVAILABLE_MESSAGE);
    expect(err.message).toContain("internal_failure");
    expect(tokenCalls).toBe(3);
  });

  it("still asks to sign in again when Google revoked the grant", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return Response.json({ error: "invalid_grant", error_description: "Bad" }, { status: 400 });
    });
    await expect(addDemoAccount(mailbox)).rejects.toThrow("Google sign-in expired");
    expect(calls).toBe(1);
  });
});

it("loads installed grants only for the current OAuth client", async () => {
  const existing = {
    accessToken: "first",
    expiresAt: Date.now() + 3600_000,
    refreshToken: "refresh",
  };
  const file = path.join(stateDir.path, "google-tokens.json");
  await fs.writeFile(
    file,
    JSON.stringify({
      version: 1,
      accounts: {
        "valid@example.test": JSON.stringify({ ...existing, clientId: "client" }),
        "other@example.test": JSON.stringify({ ...existing, clientId: "another-client" }),
      },
    }),
  );
  requestMain.mockImplementation(async (kind: string, { items }: { items: string[] }) =>
    kind === "unsealMany" ? items : undefined,
  );
  await googleAuth.load();
  expect(await googleAuth.getAccessToken("valid@example.test")).toBe("first");
  expect(googleAuth.isSignedIn("other@example.test")).toBe(false);
  await googleAuth.removeTokens("valid@example.test");
  expect(JSON.parse(await fs.readFile(file, "utf-8"))).toEqual({ version: 1, accounts: {} });
});

it("doesn't save an old Google profile after the backend has restarted", async () => {
  const request = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input).endsWith("/userinfo")) setPlatform({} as Platform);
    return request(input, init);
  });
  const result = googleAuth.addDemoAccount!({
    provider: "gmail",
    email: "me@example.com",
    refreshTokens: { desktop: "refresh" },
  });
  await expect(result).rejects.toThrow("Otter account changed");
  expect(googleAuth.isSignedIn("me@example.com")).toBe(false);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
  expect(saved).toEqual([]);
});

it("opens other mail when the grant file can't be read and refuses to overwrite it", async () => {
  const file = path.join(stateDir.path, "google-tokens.json");
  const damaged = '{"version":1,"accounts":{';
  await fs.writeFile(file, damaged);
  await googleAuth.load();
  expect(googleAuth.isSignedIn("me@example.com")).toBe(false);
  await expect(
    googleAuth.addDemoAccount!({
      provider: "gmail",
      email: "me@example.com",
      refreshTokens: { desktop: "refresh" },
    }),
  ).rejects.toThrow("Couldn't open stored Google sign-ins.");
  expect(await fs.readFile(file, "utf-8")).toBe(damaged);
  expect(saved).toHaveLength(0);
});

it("never resubmits a spent authorization code on a server failure", async () => {
  const request = globalThis.fetch;
  let exchanges = 0;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input) !== "https://oauth2.googleapis.com/token") return request(input, init);
    exchanges++;
    return Response.json({ error: "server_error" }, { status: 500 });
  });
  await expect(googleAuth.addAccount("me@example.com")).rejects.toThrow(
    `Google OAuth authorization failed: Error: ${GOOGLE_UNAVAILABLE_MESSAGE} (server_error)`,
  );
  expect(exchanges).toBe(1);
  expect(saved).toHaveLength(0);
});

it.each(["refresh", null])(
  "keeps unfamiliar grant and file fields with refresh token %s when another mailbox is removed",
  async (refreshToken) => {
    const grant = {
      clientId: "client",
      accessToken: "cached",
      refreshToken,
      ...(refreshToken === null ? { scope: null } : {}),
      expiresAt: Date.now() + 3600_000,
      future: { value: true },
    };
    const file = path.join(stateDir.path, "google-tokens.json");
    const header = { version: 1, source: "newer" };
    await fs.writeFile(
      file,
      JSON.stringify({
        ...header,
        accounts: { keep: JSON.stringify(grant), remove: JSON.stringify(grant) },
      }),
    );
    requestMain.mockImplementation(
      async (kind: string, params: { items?: string[]; text?: string }) =>
        kind === "unsealMany" ? params.items : params.text,
    );
    await googleAuth.load();
    await googleAuth.removeTokens("remove");
    const stored = JSON.parse(await fs.readFile(file, "utf8"));
    expect(stored).toMatchObject(header);
    expect(Object.keys(stored.accounts)).toEqual(["keep"]);
    expect(JSON.parse(stored.accounts.keep)).toEqual(grant);
  },
);
