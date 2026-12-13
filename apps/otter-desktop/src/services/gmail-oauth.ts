import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  GMAIL_MAIL_SCOPE,
  gmailScopes,
  grantedServices,
  type ResourceKind,
} from "@otter/contracts";
import type { DemoGmailMailbox } from "@otter/contracts/demo";
import {
  accountStore,
  broadcast,
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  logger,
  SIGNED_OUT_MESSAGE,
  SignInCancelledError,
  SignInTimedOutError,
  type MailAccount,
  type GoogleAuth,
  type GoogleSignIn,
} from "@otter/core";

import { appInfo } from "../backend-protocol.ts";
import { requestMain } from "../main-link.ts";
import { getCredentials } from "./credentials-store.ts";
import { loopbackSignIn } from "./loopback-sign-in.ts";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

const IDENTITY_SCOPES = ["openid", "email", "profile"];

type StoredTokens = {
  /** The OAuth client that issued these tokens; Google only refreshes them for that client. */
  clientId?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope?: string;
};

type TokenFile = { version: 1; accounts: Record<string, string> };

let storeCache: Map<string, StoredTokens> | null = null;
let storeLoad: Promise<Map<string, StoredTokens>> | null = null;
let storeWrite: Promise<void> = Promise.resolve();

function tokenFilePath(): string {
  return path.join(appInfo().stateDir, "google-tokens.json");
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
    const [{ clientId }, plains] = await Promise.all([
      getCredentials(),
      requestMain("unsealMany", { items: entries.map(([, sealed]) => sealed) }),
    ]);
    for (let i = 0; i < entries.length; i++) {
      const accountId = entries[i]![0];
      const plain = plains[i];
      if (!plain) {
        logger.warn("oauth", "Couldn't load stored Google sign-in", { accountId });
        continue;
      }
      try {
        const tokens = JSON.parse(plain) as StoredTokens;
        // Google only refreshes a grant for the client that issued it; another's needs a new sign-in.
        if (tokens.clientId === clientId) store.set(accountId, tokens);
      } catch (err) {
        logger.warn("oauth", "Couldn't load stored Google sign-in", {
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

class SignInExpiredError extends Error {
  constructor(detail: string) {
    super(`Google sign-in expired (${detail}). Sign in to this account again.`);
  }
}

type TokenResponse = {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

// Google's own failures, which pass: a refresh retries them, sync tries again later.
const UNAVAILABLE_ERRORS = new Set(["internal_failure", "server_error", "temporarily_unavailable"]);
const REFRESH_RETRY_DELAYS_MS = [1000, 3000];

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const { clientId, clientSecret } = await getCredentials();
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
    });
    const json = (await response.json().catch(() => ({}))) as TokenResponse;
    if (response.ok && !json.error) return json;
    const detail = json.error_description || json.error || `HTTP ${response.status}`;
    if (json.error === "invalid_grant") throw new SignInExpiredError(detail);
    if (response.status < 500 && !UNAVAILABLE_ERRORS.has(json.error ?? "")) {
      throw new Error(`Google token request failed: ${detail}`);
    }
    // An authorization code is spent on the first try; only a refresh can be repeated.
    const delay = params.grant_type === "refresh_token" && REFRESH_RETRY_DELAYS_MS[attempt];
    if (!delay) throw new Error(`${GOOGLE_UNAVAILABLE_MESSAGE} (${detail})`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

function toStored(
  clientId: string,
  response: TokenResponse,
  previousRefreshToken?: string,
): StoredTokens {
  const refreshToken = response.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    throw new Error("Google did not return a refresh token. Sign in to this account again.");
  }
  return {
    clientId,
    accessToken: response.access_token,
    refreshToken,
    expiresAt: Date.now() + (response.expires_in ?? 3600) * 1000,
    ...(response.scope ? { scope: response.scope } : {}),
  };
}

const { authorize, cancelSignIn } = loopbackSignIn("Google", AUTHORIZE_URL);

function authorizeInBrowser(opts: {
  purpose: "mail" | "identity";
  services?: ResourceKind[];
  loginHint?: string;
}) {
  return authorize(async () => ({
    client_id: (await getCredentials()).clientId,
    scope: (opts.purpose === "mail" ? gmailScopes(opts.services) : IDENTITY_SCOPES).join(" "),
    // Mail always needs a refresh token. Identity only needs the user to choose an account.
    ...(opts.purpose === "mail"
      ? { access_type: "offline", prompt: "consent" }
      : { prompt: "select_account" }),
    ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
  }));
}

async function addAccount(loginHint?: string, services?: ResourceKind[]): Promise<GoogleSignIn> {
  let tokens: StoredTokens;
  try {
    const { code, redirectUri, verifier } = await authorizeInBrowser({
      purpose: "mail",
      loginHint,
      services,
    });
    tokens = toStored(
      (await getCredentials()).clientId,
      await tokenRequest({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    );
  } catch (err) {
    if (err instanceof SignInCancelledError || err instanceof SignInTimedOutError) throw err;
    throw new Error(`Google OAuth authorization failed: ${String(err)}`, { cause: err });
  }
  // The other scopes are optional: the features that need them fall back without them.
  const wantsMail = !services || services.includes("mail");
  if (wantsMail && tokens.scope && !tokens.scope.split(" ").includes(GMAIL_MAIL_SCOPE)) {
    throw new Error(GMAIL_ACCESS_MISSING_MESSAGE);
  }
  return { ...(await saveAccount(tokens)), granted: grantedServices(tokens.scope) };
}

async function addDemoAccount(mailbox: DemoGmailMailbox): Promise<MailAccount> {
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    throw new Error(
      `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
    );
  }
  const response = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
  return saveAccount(toStored((await getCredentials()).clientId, response, refreshToken));
}

async function saveAccount(tokens: StoredTokens): Promise<MailAccount> {
  // Right after a new grant, Google can answer 500 for a few seconds.
  let userInfoResponse: Response;
  for (let attempt = 1; ; attempt++) {
    userInfoResponse = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (userInfoResponse.status < 500 || attempt === 4) break;
    await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
  }
  if (!userInfoResponse.ok) {
    throw new Error(
      `Failed to fetch Google user info: ${userInfoResponse.status} ${userInfoResponse.statusText}`,
    );
  }
  const userInfo = (await userInfoResponse.json()) as {
    email?: string;
    name?: string;
    picture?: string;
  };
  if (!userInfo.email) {
    throw new Error("Google user info did not return an email address.");
  }

  const email = userInfo.email;
  const store = await loadStore();
  store.set(email, tokens);
  await saveStore();
  tokenCache.delete(email);

  // Signing in again (a new permission, an expired sign-in) keeps what the mailbox already had:
  // its display name, color, signature, addresses. Not another kind of mailbox's at that address.
  const existing = await accountStore.getAccount(email);
  const account: MailAccount = {
    ...(existing && (existing.provider ?? "gmail") === "gmail" ? existing : {}),
    id: email,
    email,
    name: userInfo.name ?? email,
    picture: userInfo.picture,
  };
  await accountStore.addAccount(account);
  return account;
}

async function signInForIdToken(): Promise<string> {
  const { code, redirectUri, verifier } = await authorizeInBrowser({ purpose: "identity" });
  const response = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  if (!response.id_token) throw new Error("Google did not return an ID token.");
  return response.id_token;
}

async function loadSignIns(): Promise<void> {
  await loadStore();
}

function isSignedIn(accountId: string): boolean {
  return storeCache?.has(accountId) ?? true;
}

const REFRESH_AHEAD_MS = 2 * 60_000;

type CachedToken = { accessToken: string; expiresAt: number };

const tokenCache = new Map<string, CachedToken>();
const tokenLoads = new Map<string, Promise<string>>();

async function refreshTokens(accountId: string): Promise<TokenResponse> {
  const store = await loadStore();
  const stored = store.get(accountId);
  if (!stored) throw new Error(SIGNED_OUT_MESSAGE);
  let response: TokenResponse;
  try {
    response = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: stored.refreshToken,
    });
  } catch (err) {
    // Signed in again (or removed) meanwhile: that sign-in is what counts now.
    if (err instanceof SignInExpiredError && store.get(accountId) === stored) {
      logger.warn("oauth", "Google revoked this account's sign-in", { accountId });
      store.delete(accountId);
      await saveStore();
      broadcast("gmail:accounts-changed");
    }
    throw err;
  }
  const refreshed = toStored((await getCredentials()).clientId, response, stored.refreshToken);
  // The account may have been removed, or signed in again, while the refresh was in flight.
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
}

async function loadAccessToken(accountId: string, forceRefresh: boolean): Promise<string> {
  const stored = (await loadStore()).get(accountId);
  if (!stored) throw new Error(SIGNED_OUT_MESSAGE);
  if (!forceRefresh && stored.expiresAt - REFRESH_AHEAD_MS > Date.now()) {
    tokenCache.set(accountId, { accessToken: stored.accessToken, expiresAt: stored.expiresAt });
    return stored.accessToken;
  }
  return (await refreshTokens(accountId)).access_token;
}

async function getIdToken(accountId: string): Promise<string> {
  const { id_token } = await refreshTokens(accountId);
  if (!id_token)
    throw new Error("Google did not return an ID token. Sign in to this account again.");
  return id_token;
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
  // A 401 on a token that a running load is about to replace: join that load.
  if (pending && !(opts?.forceRefresh && cached)) return pending;
  if (opts?.forceRefresh) tokenCache.delete(accountId);
  const load = loadAccessToken(accountId, opts?.forceRefresh === true).finally(() => {
    if (tokenLoads.get(accountId) === load) tokenLoads.delete(accountId);
  });
  tokenLoads.set(accountId, load);
  return load;
}

async function removeAccountTokens(accountId: string): Promise<void> {
  const store = await loadStore();
  // With the store entry, so a refresh landing in between can't cache it again.
  tokenCache.delete(accountId);
  if (store.delete(accountId)) await saveStore();
}

export const googleAuth: GoogleAuth = {
  load: loadSignIns,
  addAccount,
  addDemoAccount,
  cancelSignIn,
  isSignedIn,
  getAccessToken,
  getIdToken,
  removeTokens: removeAccountTokens,
  signInForIdToken,
};
