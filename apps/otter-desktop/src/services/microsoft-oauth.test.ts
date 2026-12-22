import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { requestMain, stateDir } = vi.hoisted(() => ({
  requestMain: vi.fn(),
  stateDir: { path: "" },
}));

vi.mock("../main-link.ts", () => ({ requestMain }));
vi.mock("../backend-protocol.ts", async (original) => ({
  ...(await original<typeof import("../backend-protocol.ts")>()),
  appInfo: () => ({ stateDir: stateDir.path }),
}));

import { MICROSOFT_AUTHORITY } from "@otter/contracts";
import { GRAPH_ME_URL } from "@otter/core";
import { setPlatform, type Platform } from "@otter/core/testing";

import { microsoftAuth } from "./microsoft-oauth.ts";

const realFetch = globalThis.fetch;
let authorized = "";
const tokenScopes: string[] = [];

beforeEach(async () => {
  process.env.OTTER_MICROSOFT_CLIENT_ID = "client";
  setPlatform({
    files: { read: async () => null },
    broadcast: vi.fn(),
    log: vi.fn(),
  } as unknown as Platform);
  stateDir.path = await fs.mkdtemp(path.join(os.tmpdir(), "microsoft-oauth-"));
  tokenScopes.length = 0;
  requestMain.mockImplementation(async (kind: string, params: { url?: string; text?: string }) => {
    if (kind === "seal") return params.text;
    if (kind === "openExternal") {
      const consent = new URL(params.url!).searchParams;
      authorized = consent.get("scope") ?? "";
      await realFetch(`${consent.get("redirect_uri")}?state=${consent.get("state")}&code=code`);
    }
  });
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${MICROSOFT_AUTHORITY}/token`) {
      tokenScopes.push(new URLSearchParams(String(init?.body)).get("scope") ?? "");
      return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
    }
    if (url.startsWith(GRAPH_ME_URL.split("?")[0]!)) {
      return Response.json({ mail: "me@contoso.test", displayName: "Me" });
    }
    if (url.startsWith("http://127.0.0.1:")) return realFetch(input, init);
    throw new Error(`Unexpected request: ${url}`);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(stateDir.path, { recursive: true, force: true });
});

it("asks Microsoft only for the services chosen, at sign-in and on every refresh", async () => {
  await expect(microsoftAuth.addAccount("me@contoso.test", ["calendar"])).resolves.toMatchObject({
    email: "me@contoso.test",
  });
  await microsoftAuth.getAccessToken("me@contoso.test", { forceRefresh: true });
  for (const scope of [authorized, ...tokenScopes]) {
    expect(scope).toContain("Calendars.ReadWrite");
    expect(scope).not.toContain("Mail.");
  }
  expect(tokenScopes).toHaveLength(2);
});

it("adds shared scopes only on request, and keeps address-only access through refresh", async () => {
  const id = "me@contoso.test";
  await microsoftAuth.addAccount(id, ["mail"]);
  expect(authorized).not.toContain(".Shared");
  expect(authorized).not.toContain("User.ReadBasic.All");
  await microsoftAuth.addAccount(id, ["mail"], undefined, "address");
  await microsoftAuth.getAccessToken(id, { forceRefresh: true });
  for (const scope of [authorized, ...tokenScopes.slice(1)]) {
    expect(scope).toContain("Mail.ReadWrite.Shared");
    expect(scope).toContain("Mail.Send.Shared");
    expect(scope).not.toContain("User.ReadBasic.All");
  }
});

it("doesn’t save a different account chosen during shared mailbox consent", async () => {
  await expect(
    microsoftAuth.addAccount("other@contoso.test", ["mail"], undefined, "directory"),
  ).rejects.toThrow("Choose other@contoso.test");
  expect(microsoftAuth.isSignedIn("me@contoso.test")).toBe(false);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
});

it("keeps a rotated Microsoft grant in the installed sealed format", async () => {
  const mailbox = {
    provider: "outlook" as const,
    email: "me@contoso.test",
    refreshTokens: { desktop: "refresh" },
  };
  await microsoftAuth.addDemoAccount!(mailbox);
  vi.stubGlobal("fetch", async () =>
    Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }),
  );
  expect(await microsoftAuth.getAccessToken(mailbox.email, { forceRefresh: true })).toBe("new");
  const file = JSON.parse(
    await fs.readFile(path.join(stateDir.path, "microsoft-tokens.json"), "utf8"),
  );
  expect(file.version).toBe(1);
  expect(JSON.parse(file.accounts[mailbox.email])).toMatchObject({
    accessToken: "new",
    refreshToken: "rotated",
  });
});

it("discards a Microsoft identity response from the previous host", async () => {
  const request = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    if (String(input) === GRAPH_ME_URL) setPlatform({} as Platform);
    return request(input, init);
  });
  await expect(
    microsoftAuth.addDemoAccount!({
      provider: "outlook",
      email: "me@contoso.test",
      refreshTokens: { desktop: "refresh" },
    }),
  ).rejects.toThrow("Otter account changed");
  expect(microsoftAuth.isSignedIn("me@contoso.test")).toBe(false);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
});

it("retries a locked keychain without losing the installed Microsoft grant", async () => {
  const file = path.join(stateDir.path, "microsoft-tokens.json");
  const id = "me@contoso.test";
  const saved = JSON.stringify({ version: 1, accounts: { [id]: "sealed" } });
  await fs.writeFile(file, saved);
  requestMain.mockRejectedValueOnce(new Error("locked"));
  await microsoftAuth.load();
  expect(microsoftAuth.isSignedIn(id)).toBe(false);
  requestMain.mockResolvedValueOnce([
    JSON.stringify({ accessToken: "cached", expiresAt: Date.now() + 3600_000 }),
  ]);
  expect(await microsoftAuth.getAccessToken(id)).toBe("cached");
  expect(microsoftAuth.isSignedIn(id)).toBe(true);
  expect(await fs.readFile(file, "utf-8")).toBe(saved);
});

it("preserves the original encryption failure and can retry a Microsoft sign-in", async () => {
  const mailbox = {
    provider: "outlook" as const,
    email: "me@contoso.test",
    refreshTokens: { desktop: "refresh" },
  };
  const error = new Error("Encryption failed");
  requestMain.mockRejectedValueOnce(error);
  await expect(microsoftAuth.addDemoAccount!(mailbox)).rejects.toBe(error);
  expect(microsoftAuth.isSignedIn(mailbox.email)).toBe(false);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
  await microsoftAuth.addDemoAccount!(mailbox);
  expect(microsoftAuth.isSignedIn(mailbox.email)).toBe(true);
});

it("shares a refused refresh and removes only that Microsoft grant", async () => {
  const file = path.join(stateDir.path, "microsoft-tokens.json");
  const cached = {
    accessToken: "cached",
    expiresAt: Date.now() + 3600_000,
    refreshToken: null,
    extra: true,
  };
  const expired = { accessToken: "old", expiresAt: 0, refreshToken: "refresh" };
  await fs.writeFile(
    file,
    JSON.stringify({
      version: 1,
      source: "newer",
      accounts: {
        keep: JSON.stringify(cached),
        refused: JSON.stringify(expired),
      },
    }),
  );
  requestMain.mockResolvedValueOnce([JSON.stringify(cached), JSON.stringify(expired)]);
  const refresh = vi.fn(async () =>
    Response.json({ error: "interaction_required" }, { status: 400 }),
  );
  vi.stubGlobal("fetch", refresh);
  await microsoftAuth.load();
  expect(await microsoftAuth.getAccessToken("keep")).toBe("cached");
  const results = await Promise.allSettled([
    microsoftAuth.getAccessToken("refused"),
    microsoftAuth.getAccessToken("refused"),
  ]);
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(microsoftAuth.isSignedIn("refused")).toBe(false);
  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  expect(stored.source).toBe("newer");
  expect(Object.keys(stored.accounts)).toEqual(["keep"]);
  expect(JSON.parse(stored.accounts.keep)).toEqual(cached);
});

it("keeps the sign-in error text when Microsoft refuses the code", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
  await expect(microsoftAuth.addAccount("me@contoso.test")).rejects.toThrow(
    "Microsoft sign-in failed: Error: invalid_grant",
  );
});
