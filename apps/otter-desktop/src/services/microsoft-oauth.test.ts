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
import {
  mockHttp,
  mockTransport,
  setTestHttpClient,
  testClock,
  setTestHost,
  type Platform,
} from "@otter/core/testing";

import { microsoftAuth } from "./microsoft-oauth.ts";

let authorized = "";
const tokenScopes: string[] = [];

let time: Awaited<ReturnType<typeof testClock>>;

beforeEach(async () => {
  time = await testClock();
  vi.stubEnv("OTTER_MICROSOFT_CLIENT_ID", "client");
  setTestHost({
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
      await fetch(`${consent.get("redirect_uri")}?state=${consent.get("state")}&code=code`);
    }
  });
  mockHttp(async (url, init) => {
    if (url === `${MICROSOFT_AUTHORITY}/token`) {
      const params = await new Request(url, init).formData();
      tokenScopes.push(String(params.get("scope") ?? ""));
      return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
    }
    if (url.startsWith(GRAPH_ME_URL.split("?")[0]!)) {
      return Response.json({ mail: "me@contoso.test", displayName: "Me" });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
});

afterEach(async () => {
  await time.close();
  setTestHttpClient();
  vi.unstubAllEnvs();
  await fs.rm(stateDir.path, { recursive: true, force: true });
});

it("asks Microsoft only for the services chosen, at sign-in and on every refresh", async () => {
  await expect(
    time.run(microsoftAuth.addAccount("me@contoso.test", ["calendar"])),
  ).resolves.toMatchObject({
    email: "me@contoso.test",
  });
  await time.run(microsoftAuth.getAccessToken("me@contoso.test", { forceRefresh: true }));
  for (const scope of [authorized, ...tokenScopes]) {
    expect(scope).toContain("Calendars.ReadWrite");
    expect(scope).not.toContain("Mail.");
  }
  expect(tokenScopes).toHaveLength(2);
});

it("adds shared scopes only on request, and keeps address-only access through refresh", async () => {
  const id = "me@contoso.test";
  await time.run(microsoftAuth.addAccount(id, ["mail"]));
  expect(authorized).not.toContain(".Shared");
  expect(authorized).not.toContain("User.ReadBasic.All");
  await time.run(microsoftAuth.addAccount(id, ["mail"], undefined, "address"));
  await time.run(microsoftAuth.getAccessToken(id, { forceRefresh: true }));
  for (const scope of [authorized, ...tokenScopes.slice(1)]) {
    expect(scope).toContain("Mail.ReadWrite.Shared");
    expect(scope).toContain("Mail.Send.Shared");
    expect(scope).not.toContain("User.ReadBasic.All");
  }
});

it("doesn’t save a different account chosen during shared mailbox consent", async () => {
  await expect(
    time.run(microsoftAuth.addAccount("other@contoso.test", ["mail"], undefined, "directory")),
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
  await time.run(microsoftAuth.addDemoAccount!(mailbox));
  mockHttp(async () =>
    Response.json({ access_token: "new", refresh_token: "rotated", expires_in: 3600 }),
  );
  expect(await time.run(microsoftAuth.getAccessToken(mailbox.email, { forceRefresh: true }))).toBe(
    "new",
  );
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
  const request = mockTransport();
  mockHttp(async (url, init) => {
    if (url === GRAPH_ME_URL) setTestHost({} as Platform);
    return request(url, init);
  });
  await expect(
    time.run(
      microsoftAuth.addDemoAccount!({
        provider: "outlook",
        email: "me@contoso.test",
        refreshTokens: { desktop: "refresh" },
      }),
    ),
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
  await time.run(microsoftAuth.load());
  expect(microsoftAuth.isSignedIn(id)).toBe(false);
  requestMain.mockResolvedValueOnce([
    JSON.stringify({
      accessToken: "cached",
      expiresAt: time.clock.currentTimeMillisUnsafe() + 3600_000,
    }),
  ]);
  expect(await time.run(microsoftAuth.getAccessToken(id))).toBe("cached");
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
  await expect(time.run(microsoftAuth.addDemoAccount!(mailbox))).rejects.toBe(error);
  expect(microsoftAuth.isSignedIn(mailbox.email)).toBe(false);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
  await time.run(microsoftAuth.addDemoAccount!(mailbox));
  expect(microsoftAuth.isSignedIn(mailbox.email)).toBe(true);
});

it("shares a refused refresh and removes only that Microsoft grant", async () => {
  const file = path.join(stateDir.path, "microsoft-tokens.json");
  const cached = {
    accessToken: "cached",
    expiresAt: time.clock.currentTimeMillisUnsafe() + 3600_000,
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
  mockHttp(refresh);
  await time.run(microsoftAuth.load());
  expect(await time.run(microsoftAuth.getAccessToken("keep"))).toBe("cached");
  const results = await Promise.allSettled([
    time.run(microsoftAuth.getAccessToken("refused")),
    time.run(microsoftAuth.getAccessToken("refused")),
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
  mockHttp(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
  await expect(time.run(microsoftAuth.addAccount("me@contoso.test"))).rejects.toThrow(
    "Microsoft sign-in failed: Error: invalid_grant",
  );
});

it("loads an installed Microsoft grant and reuses the rotated token at its next expiry", async () => {
  const file = path.join(stateDir.path, "microsoft-tokens.json");
  const id = "me@contoso.test";
  const grant = {
    accessToken: "cached",
    refreshToken: "original",
    scope: "openid Mail.ReadWrite",
    expiresAt: time.clock.currentTimeMillisUnsafe() + 3600_000,
  };
  await fs.writeFile(file, JSON.stringify({ version: 1, accounts: { [id]: "sealed" } }));
  requestMain.mockResolvedValueOnce([JSON.stringify(grant)]);
  const tokens: string[] = [];
  mockHttp(async (url, init) => {
    expect(url).toBe(`${MICROSOFT_AUTHORITY}/token`);
    const params = await new Request(url, init).formData();
    expect(params.get("scope")).toBe(grant.scope);
    tokens.push(String(params.get("refresh_token")));
    return Response.json({
      access_token: "access" + tokens.length,
      refresh_token: "rotated" + tokens.length,
      expires_in: 3600,
    });
  });
  await time.run(microsoftAuth.load());
  expect(await time.run(microsoftAuth.getAccessToken(id))).toBe("cached");
  expect(tokens).toEqual([]);
  await time.adjust(3600_000);
  expect(await time.run(microsoftAuth.getAccessToken(id))).toBe("access1");
  await time.adjust(3600_000);
  expect(await time.run(microsoftAuth.getAccessToken(id))).toBe("access2");
  expect(tokens).toEqual(["original", "rotated1"]);
  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  expect(stored.version).toBe(1);
  expect(JSON.parse(stored.accounts[id])).toEqual({
    ...grant,
    accessToken: "access2",
    refreshToken: "rotated2",
    expiresAt: time.clock.currentTimeMillisUnsafe() + 3600_000,
  });
});

it("releases a refused Microsoft profile response without saving credentials", async () => {
  const request = mockTransport();
  let signal: AbortSignal | undefined;
  mockHttp(async (url, init) => {
    if (url !== GRAPH_ME_URL) return request(url, init);
    signal = init.signal ?? undefined;
    return new Response("access denied", { status: 403 });
  });
  await expect(time.run(microsoftAuth.addAccount())).rejects.toThrow(
    "Couldn't ask Microsoft who signed in (403).",
  );
  expect(signal?.aborted).toBe(true);
  expect(await fs.readdir(stateDir.path)).toEqual([]);
});
