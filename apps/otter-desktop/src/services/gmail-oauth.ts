import {
  GMAIL_MAIL_SCOPE,
  gmailScopes,
  grantedServices,
  type ResourceKind,
} from "@otter/contracts";
import type { DemoGmailMailbox } from "@otter/contracts/demo";
import {
  accountStore,
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SignInCancelledError,
  SignInTimedOutError,
  type MailAccount,
  type GoogleAuth,
  type GoogleSignIn,
} from "@otter/core";

import { oauthFile } from "./oauth-file.ts";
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

async function tokenRequest(
  params: Record<string, string>,
  assertActive?: () => void,
): Promise<TokenResponse> {
  const { clientId, clientSecret } = await getCredentials();
  for (let attempt = 0; ; attempt++) {
    assertActive?.();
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
  const check = accountStore.captureAuthorization(loginHint);
  let tokens: StoredTokens;
  try {
    const { code, redirectUri, verifier } = await authorizeInBrowser({
      purpose: "mail",
      loginHint,
      services,
    });
    check();
    tokens = toStored(
      (await getCredentials()).clientId,
      await tokenRequest(
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        check,
      ),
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
  return { ...(await saveAccount(tokens, check)), granted: grantedServices(tokens.scope) };
}

async function addDemoAccount(mailbox: DemoGmailMailbox): Promise<MailAccount> {
  const check = accountStore.captureAuthorization(mailbox.email);
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    throw new Error(
      `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
    );
  }
  const response = await tokenRequest(
    { grant_type: "refresh_token", refresh_token: refreshToken },
    check,
  );
  return saveAccount(toStored((await getCredentials()).clientId, response, refreshToken), check);
}

async function saveAccount(
  tokens: StoredTokens,
  check: (id?: string) => void,
): Promise<MailAccount> {
  // Right after a new grant, Google can answer 500 for a few seconds.
  let userInfoResponse: Response;
  for (let attempt = 1; ; attempt++) {
    check();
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
  return store.save(
    { email, name: userInfo.name ?? email, picture: userInfo.picture },
    tokens,
    check,
  );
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

const store = oauthFile<StoredTokens>("gmail", {
  async accepts() {
    // Google refreshes grants only for the client that issued them.
    const { clientId } = await getCredentials();
    return (tokens) => tokens.clientId === clientId;
  },
  async refresh(stored, assertActive) {
    try {
      const response = await tokenRequest(
        {
          grant_type: "refresh_token",
          refresh_token: stored.refreshToken,
        },
        assertActive,
      );
      assertActive();
      return {
        tokens: toStored((await getCredentials()).clientId, response, stored.refreshToken),
        idToken: response.id_token,
      };
    } catch (error) {
      if (error instanceof SignInExpiredError) return null;
      throw error;
    }
  },
});

export const googleAuth: GoogleAuth = {
  ...store.auth,
  addAccount,
  addDemoAccount,
  cancelSignIn,
  signInForIdToken,
};
