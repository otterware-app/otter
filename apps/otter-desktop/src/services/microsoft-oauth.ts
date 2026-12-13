import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  MICROSOFT_AUTHORITY,
  OUTLOOK_SCOPES,
  grantedServices,
  outlookScopes,
  type ResourceKind,
} from "@otter/contracts";
import type { DemoOutlookMailbox } from "@otter/contracts/demo";
import {
  broadcast,
  GRAPH_ME_URL,
  logger,
  OUTLOOK_SIGNED_OUT_MESSAGE,
  SignInCancelledError,
  SignInTimedOutError,
  signInFromMe,
  type MicrosoftAuth,
  type MicrosoftSignIn,
} from "@otter/core";

import { appInfo } from "../backend-protocol.ts";
import { requestMain } from "../main-link.ts";
import { loopbackSignIn } from "./loopback-sign-in.ts";

declare const __MICROSOFT_CLIENT_ID__: string;

const AUTHORIZE_URL = `${MICROSOFT_AUTHORITY}/authorize`;
const TOKEN_URL = `${MICROSOFT_AUTHORITY}/token`;

function clientId(): string {
  return process.env.OTTER_MICROSOFT_CLIENT_ID?.trim() || __MICROSOFT_CLIENT_ID__;
}

function requireClientId(): string {
  const id = clientId();
  if (!id) {
    throw new Error(
      "This build has no Microsoft OAuth client. Set OTTER_MICROSOFT_CLIENT_ID (see .env.example).",
    );
  }
  return id;
}

type StoredTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** What the sign-in asked for, which each refresh must ask again (no more); absent: everything. */
  scope?: string;
};

type TokenFile = { version: 1; accounts: Record<string, string> };

let storeCache: Map<string, StoredTokens> | null = null;
let storeLoad: Promise<Map<string, StoredTokens>> | null = null;
let storeWrite: Promise<void> = Promise.resolve();

function tokenFilePath(): string {
  return path.join(appInfo().stateDir, "microsoft-tokens.json");
}

function loadStore(): Promise<Map<string, StoredTokens>> {
  return (storeLoad ??= readStore().then((store) => (storeCache = store)));
}

async function readStore(): Promise<Map<string, StoredTokens>> {
  const store = new Map<string, StoredTokens>();
  try {
    const file = JSON.parse(await fs.readFile(tokenFilePath(), "utf-8")) as TokenFile;
    const entries = Object.entries(file.accounts ?? {});
    if (entries.length === 0) return store;
    const plains = await requestMain("unsealMany", { items: entries.map(([, sealed]) => sealed) });
    for (let i = 0; i < entries.length; i++) {
      const accountId = entries[i]![0];
      const plain = plains[i];
      if (!plain) {
        logger.warn("oauth", "Couldn't load stored Microsoft sign-in", { accountId });
        continue;
      }
      try {
        store.set(accountId, JSON.parse(plain) as StoredTokens);
      } catch (err) {
        logger.warn("oauth", "Couldn't load stored Microsoft sign-in", {
          accountId,
          error: String(err),
        });
      }
    }
  } catch {
    // No tokens yet.
  }
  return store;
}

async function saveStore(): Promise<void> {
  const store = await loadStore();
  const accounts: Record<string, string> = {};
  for (const [accountId, tokens] of store) {
    accounts[accountId] = await requestMain("seal", { text: JSON.stringify(tokens) });
  }
  const body = JSON.stringify({ version: 1, accounts } satisfies TokenFile, null, 2);
  // Serialize writes so a slow one never lands after a newer one.
  storeWrite = storeWrite.then(async () => {
    const file = tokenFilePath();
    await fs.writeFile(`${file}.tmp`, body, { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
  });
  await storeWrite;
}

class SignInExpiredError extends Error {}

type TokenResponse = {
  access_token: string;
  id_token?: string;
  scope?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

async function tokenRequest(
  params: Record<string, string>,
  scope = OUTLOOK_SCOPES.join(" "),
): Promise<TokenResponse> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: requireClientId(), scope, ...params }),
  });
  const json = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || json.error) {
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    if (json.error === "invalid_grant" || json.error === "interaction_required") {
      throw new SignInExpiredError(detail);
    }
    throw new Error(`Microsoft token request failed: ${detail}`);
  }
  return json;
}

function toStored(
  response: TokenResponse,
  previousRefreshToken?: string,
  scope?: string,
): StoredTokens {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    throw new Error("Microsoft did not return a refresh token. Sign in to this mailbox again.");
  }
  return {
    accessToken: response.access_token,
    refreshToken,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    ...(scope ? { scope } : {}),
  };
}

const { authorize, cancelSignIn } = loopbackSignIn("Microsoft", AUTHORIZE_URL);

async function addAccount(loginHint?: string, services?: ResourceKind[]): Promise<MicrosoftSignIn> {
  const scope = outlookScopes(services).join(" ");
  let tokens: StoredTokens;
  let granted: ResourceKind[] | undefined;
  try {
    const { code, redirectUri, verifier } = await authorize(async () => ({
      client_id: requireClientId(),
      response_mode: "query",
      scope,
      prompt: "select_account",
      ...(loginHint ? { login_hint: loginHint } : {}),
    }));
    const response = await tokenRequest(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      scope,
    );
    granted = grantedServices(response.scope);
    tokens = toStored(response, undefined, services ? scope : undefined);
  } catch (err) {
    if (err instanceof SignInCancelledError || err instanceof SignInTimedOutError) throw err;
    throw new Error(`Microsoft sign-in failed: ${String(err)}`, { cause: err });
  }
  return { ...(await keepSignIn(tokens)), granted };
}

async function addDemoAccount(mailbox: DemoOutlookMailbox): Promise<MicrosoftSignIn> {
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    throw new Error(
      `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
    );
  }
  return keepSignIn(
    toStored(await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken })),
  );
}

async function keepSignIn(tokens: StoredTokens): Promise<MicrosoftSignIn> {
  const response = await fetch(GRAPH_ME_URL, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Couldn't ask Microsoft who signed in (${response.status}).`);
  }
  const signIn = signInFromMe((await response.json()) as Parameters<typeof signInFromMe>[0]);

  const store = await loadStore();
  store.set(signIn.email, tokens);
  await saveStore();
  tokenCache.delete(signIn.email);
  return signIn;
}

const REFRESH_AHEAD_MS = 2 * 60_000;

type CachedToken = { accessToken: string; expiresAt: number };

const tokenCache = new Map<string, CachedToken>();
const tokenLoads = new Map<string, Promise<string>>();
const refreshes = new Map<string, Promise<TokenResponse>>();

function refreshTokens(accountId: string): Promise<TokenResponse> {
  let pending = refreshes.get(accountId);
  if (pending) return pending;
  pending = (async () => {
    const store = await loadStore();
    const stored = store.get(accountId);
    if (!stored) throw new Error(OUTLOOK_SIGNED_OUT_MESSAGE);
    let response: TokenResponse;
    try {
      response = await tokenRequest(
        { grant_type: "refresh_token", refresh_token: stored.refreshToken },
        stored.scope,
      );
    } catch (err) {
      if (!(err instanceof SignInExpiredError)) throw err;
      logger.warn("oauth", "Microsoft revoked this mailbox's sign-in", {
        accountId,
        error: err.message,
      });
      // Signed in again (or removed) meanwhile: that sign-in is what counts now.
      if (store.get(accountId) === stored) {
        store.delete(accountId);
        tokenCache.delete(accountId);
        await saveStore();
        broadcast("gmail:accounts-changed");
      }
      throw new Error(OUTLOOK_SIGNED_OUT_MESSAGE, { cause: err });
    }
    const refreshed = toStored(response, stored.refreshToken, stored.scope);
    // The mailbox may have been removed, or signed in again, while the refresh was in flight.
    if (store.get(accountId) === stored) {
      store.set(accountId, refreshed);
      // Before the save yields, so a removal meanwhile also clears it.
      tokenCache.set(accountId, {
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
      });
      await saveStore();
    }
    return response;
  })().finally(() => refreshes.delete(accountId));
  refreshes.set(accountId, pending);
  return pending;
}

async function loadAccessToken(accountId: string, forceRefresh: boolean): Promise<string> {
  const stored = (await loadStore()).get(accountId);
  if (!stored) throw new Error(OUTLOOK_SIGNED_OUT_MESSAGE);
  if (!forceRefresh && stored.expiresAt - REFRESH_AHEAD_MS > Date.now()) {
    tokenCache.set(accountId, { accessToken: stored.accessToken, expiresAt: stored.expiresAt });
    return stored.accessToken;
  }
  return (await refreshTokens(accountId)).access_token;
}

async function getAccessToken(
  accountId: string,
  opts?: { forceRefresh?: boolean },
): Promise<string> {
  const cached = tokenCache.get(accountId);
  if (!opts?.forceRefresh && cached && cached.expiresAt - REFRESH_AHEAD_MS > Date.now()) {
    return cached.accessToken;
  }
  const pending = tokenLoads.get(accountId);
  if (pending && !(opts?.forceRefresh && cached)) return pending;
  if (opts?.forceRefresh) tokenCache.delete(accountId);
  const load = loadAccessToken(accountId, opts?.forceRefresh === true).finally(() => {
    if (tokenLoads.get(accountId) === load) tokenLoads.delete(accountId);
  });
  tokenLoads.set(accountId, load);
  return load;
}

async function getIdToken(accountId: string): Promise<string> {
  const { id_token } = await refreshTokens(accountId);
  if (!id_token) {
    throw new Error("Microsoft did not return an ID token. Sign in to this mailbox again.");
  }
  return id_token;
}

export const microsoftAuth: MicrosoftAuth = {
  available: async () => clientId() !== "",
  async load() {
    await loadStore();
  },
  addAccount,
  addDemoAccount,
  cancelSignIn,
  isSignedIn: (accountId) => storeCache?.has(accountId) ?? true,
  getAccessToken,
  getIdToken,
  async removeTokens(accountId) {
    const store = await loadStore();
    // With the store entry, so a refresh landing in between can't cache it again.
    tokenCache.delete(accountId);
    if (store.delete(accountId)) await saveStore();
  },
};
