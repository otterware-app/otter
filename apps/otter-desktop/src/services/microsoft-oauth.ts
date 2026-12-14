import {
  MICROSOFT_AUTHORITY,
  OUTLOOK_SCOPES,
  grantedServices,
  assertSharedMailGranted,
  outlookScopes,
  type ResourceKind,
  type SharedMailAccess,
} from "@otter/contracts";
import type { DemoOutlookMailbox } from "@otter/contracts/demo";
import {
  captureAuthorization,
  GRAPH_ME_URL,
  SignInCancelledError,
  SignInTimedOutError,
  signInFromMe,
  type MicrosoftAuth,
  type MicrosoftSignIn,
} from "@otter/core";

import { oauthFile } from "./oauth-file.ts";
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

async function addAccount(
  loginHint?: string,
  services?: ResourceKind[],
  _origin?: number,
  sharedMail?: SharedMailAccess,
): Promise<MicrosoftSignIn> {
  const check = captureAuthorization(loginHint);
  const scope = outlookScopes(services, sharedMail).join(" ");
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
    check();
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
    assertSharedMailGranted(sharedMail, response.scope);
    tokens = toStored(response, undefined, scope);
  } catch (err) {
    if (err instanceof SignInCancelledError || err instanceof SignInTimedOutError) throw err;
    throw new Error(`Microsoft sign-in failed: ${String(err)}`, { cause: err });
  }
  return {
    ...(await keepSignIn(tokens, check, sharedMail ? loginHint : undefined)),
    granted,
    sharedMail,
  };
}

async function addDemoAccount(mailbox: DemoOutlookMailbox): Promise<MicrosoftSignIn> {
  const check = captureAuthorization(mailbox.email);
  const refreshToken = mailbox.refreshTokens.desktop;
  if (!refreshToken) {
    throw new Error(
      `${mailbox.email} has no Mac app sign-in yet: run \`pnpm dev:desktop:demo --login\`.`,
    );
  }
  return keepSignIn(
    toStored(
      await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken }),
      refreshToken,
    ),
    check,
  );
}

async function keepSignIn(
  tokens: StoredTokens,
  check: (id?: string) => void,
  expectedEmail?: string,
): Promise<MicrosoftSignIn> {
  check();
  const response = await fetch(GRAPH_ME_URL, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`Couldn't ask Microsoft who signed in (${response.status}).`);
  }
  const signIn = signInFromMe((await response.json()) as Parameters<typeof signInFromMe>[0]);

  if (expectedEmail && signIn.email !== expectedEmail.toLowerCase())
    throw new Error(`Choose ${expectedEmail} when signing in.`);
  await store.save(signIn, tokens, check);
  return signIn;
}

const store = oauthFile<StoredTokens>("outlook", {
  async refresh(stored) {
    try {
      const response = await tokenRequest(
        { grant_type: "refresh_token", refresh_token: stored.refreshToken },
        stored.scope,
      );
      return {
        tokens: toStored(response, stored.refreshToken, stored.scope),
        idToken: response.id_token,
      };
    } catch (error) {
      if (error instanceof SignInExpiredError) return null;
      throw error;
    }
  },
});

export const microsoftAuth: MicrosoftAuth = {
  ...store.auth,
  available: async () => clientId() !== "",
  addAccount,
  addDemoAccount,
  cancelSignIn,
};
