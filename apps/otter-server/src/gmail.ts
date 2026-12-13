// Only the relay can unseal refresh tokens; the browser keeps the sealed value and the relay stores none.

import { gmailScopes, grantedServices, type ResourceKind } from "@otter/contracts";
import { signInPage } from "@otter/shared/sign-in-page";
import { EncryptJWT, jwtDecrypt, jwtVerify, SignJWT } from "jose";

import { googleKeys } from "./auth.ts";
import { derivedKey } from "./keys.ts";
import { verifyGoogleJwt } from "@otter/shared/google-jwt";
import type { Env } from "./env.ts";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const tokenUrl = (env: Env) => env.GOOGLE_TOKEN_URL || TOKEN_URL;
const clientId = (env: Env) => env.GOOGLE_GMAIL_CLIENT_ID;

export const callbackUrl = (env: Env) => `${env.BETTER_AUTH_URL}/v1/gmail/callback`;

const key = (env: Env, purpose: "state" | "seal") =>
  derivedKey(env.BETTER_AUTH_SECRET, `otter-mail gmail ${purpose}`);

export async function authorizeUrl(
  env: Env,
  userId: string,
  loginHint?: string,
  services?: ResourceKind[],
): Promise<string> {
  const state = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setExpirationTime("10m")
    .sign(await key(env, "state"));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: clientId(env),
    redirect_uri: callbackUrl(env),
    response_type: "code",
    scope: gmailScopes(services).join(" "),
    access_type: "offline",
    // Consent every time, so Google always returns a refresh token.
    prompt: "consent",
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return url.toString();
}

export async function stateUser(env: Env, state: string): Promise<string> {
  const { payload } = await jwtVerify(state, await key(env, "state"), { algorithms: ["HS256"] });
  return payload.sub!;
}

type GoogleTokens = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
  error?: string;
};

async function tokenRequest(env: Env, params: Record<string, string>): Promise<GoogleTokens> {
  const response = await fetch(tokenUrl(env), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId(env),
      client_secret: env.GOOGLE_GMAIL_CLIENT_SECRET,
      ...params,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as GoogleTokens;
  if (!response.ok || body.error)
    throw new GoogleTokenError(body.error ?? `HTTP ${response.status}`);
  return body;
}

export class GoogleTokenError extends Error {
  get revoked() {
    return this.message === "invalid_grant";
  }
}

export type SignInResult = {
  email: string;
  name: string;
  picture: string | null;
  sealed: string;
  accessToken: string;
  expiresIn: number;
  /** What Google's consent granted (people can untick some); absent when it didn't say. */
  granted?: ResourceKind[];
};

export async function completeSignIn(
  env: Env,
  userId: string,
  code: string,
): Promise<SignInResult> {
  const tokens = await tokenRequest(env, {
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl(env),
  });
  if (!tokens.refresh_token || !tokens.id_token) {
    throw new GoogleTokenError("Google did not return a refresh token.");
  }
  return sealSignIn(env, userId, tokens.refresh_token, tokens);
}

export async function demoSignIn(
  env: Env,
  userId: string,
  refreshToken: string,
): Promise<SignInResult> {
  const tokens = await tokenRequest(env, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  if (!tokens.id_token) throw new GoogleTokenError("Google did not return an ID token.");
  return sealSignIn(env, userId, refreshToken, tokens);
}

async function sealSignIn(
  env: Env,
  userId: string,
  refreshToken: string,
  tokens: GoogleTokens,
): Promise<SignInResult> {
  const claims = await verifyGoogleJwt(tokens.id_token!, clientId(env), googleKeys(env));
  const sealed = await new EncryptJWT({
    email: claims.email,
    refreshToken,
    clientId: clientId(env),
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(userId)
    .setIssuedAt()
    .encrypt(await key(env, "seal"));
  return {
    email: claims.email,
    name: claims.name ?? claims.email,
    picture: claims.picture ?? null,
    sealed,
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    granted: grantedServices(tokens.scope),
  };
}

export async function refresh(env: Env, userId: string, sealed: string) {
  const { payload } = await jwtDecrypt<{ refreshToken: string; clientId?: string }>(
    sealed,
    await key(env, "seal"),
    {
      subject: userId,
    },
  );
  // A grant sealed for another client can't be refreshed: sign in again.
  if (payload.clientId !== clientId(env)) throw new GoogleTokenError("invalid_grant");
  const tokens = await tokenRequest(env, {
    grant_type: "refresh_token",
    refresh_token: payload.refreshToken,
  });
  return {
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    idToken: tokens.id_token ?? null,
  };
}

export function popupResponse(env: Env, message: { result?: SignInResult; error?: string }) {
  return popupPage(env, "gmail", message);
}

export function popupPage(
  env: Env,
  provider: "gmail" | "outlook",
  message: { result?: unknown; error?: string },
) {
  const payload = JSON.stringify({ type: `otter:${provider}-sign-in`, ...message }).replace(
    /</g,
    "\\u003c",
  );
  const html = signInPage({
    title: message.error ? "Sign-in didn't work" : "Signed in",
    detail: "You can close this window.",
    ok: !message.error,
    script: `
const message = ${payload};
if (window.opener) {
  window.opener.postMessage(message, ${JSON.stringify(env.APP_ORIGIN)});
  window.close();
} else {
  // Signed in in the app's own tab (the browser blocked the popup): take the answer back there.
  location.replace(${JSON.stringify(`${env.APP_ORIGIN}/app`)} + "#${provider}-sign-in=" + encodeURIComponent(JSON.stringify(message)));
}`,
  });
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
