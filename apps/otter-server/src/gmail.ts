import * as Option from "effect/Option";
import { signInError } from "./input-errors.ts";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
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

export const authorizeUrl = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  loginHint?: string,
  services?: ResourceKind[],
): Effect.fn.Return<string, Error> {
  const secretKey = yield* key(env, "state");
  const state = yield* attempt(() =>
    new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setExpirationTime("10m")
      .sign(secretKey),
  );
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
});

export const stateUser = Effect.fnUntraced(function* (
  env: Env,
  state: string,
): Effect.fn.Return<string, Error> {
  const secretKey = yield* key(env, "state");
  const { payload } = yield* attempt(() => jwtVerify(state, secretKey, { algorithms: ["HS256"] }));
  return payload.sub!;
});

const oauthTokens = S.Struct({
  access_token: S.String,
  expires_in: S.Finite,
  refresh_token: S.optional(S.NullOr(S.String)),
  id_token: S.optional(S.NullOr(S.String)),
  scope: S.optional(S.NullOr(S.String)),
});
const readTokens = S.decodeUnknownEffect(oauthTokens, { errors: "all" });
const readError = S.decodeUnknownOption(S.Struct({ error: S.String }));
const readRefreshToken = S.decodeUnknownEffect(S.String);
function tokens(t: typeof oauthTokens.Type) {
  return {
    ...t,
    refresh_token: t.refresh_token ?? undefined,
    id_token: t.id_token ?? undefined,
    scope: t.scope ?? undefined,
  };
}
type GoogleTokens = ReturnType<typeof tokens>;
export const requestTokens = Effect.fnUntraced(function* <E extends Error>(
  url: string,
  params: Record<string, string>,
  failure: (message: string) => E,
): Effect.fn.Return<GoogleTokens, Error | E> {
  const response = yield* attempt((signal) =>
    fetch(url, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    }),
  );
  const body = yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null));
  const error = Option.getOrUndefined(readError(body))?.error;
  if (!response.ok || error) return yield* Effect.fail(failure(error ?? `HTTP ${response.status}`));
  return tokens(
    yield* readTokens(body).pipe(Effect.mapError((error) => signInError(error.issue, body))),
  );
});
const tokenRequest = (env: Env, params: Record<string, string>) =>
  requestTokens(
    tokenUrl(env),
    { client_id: clientId(env), client_secret: env.GOOGLE_GMAIL_CLIENT_SECRET, ...params },
    (message) => new GoogleTokenError(message),
  );
export class GoogleTokenError extends Data.TaggedError("GoogleTokenError")<{ message: string }> {
  constructor(message: string) {
    super({ message });
    this.name = "Error";
  }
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

export const completeSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  code: string,
): Effect.fn.Return<SignInResult, Error | GoogleTokenError> {
  const tokens = yield* tokenRequest(env, {
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl(env),
  });
  if (!tokens.refresh_token || !tokens.id_token) {
    return yield* Effect.fail(new GoogleTokenError("Google did not return a refresh token."));
  }
  return yield* sealSignIn(env, userId, tokens.refresh_token, tokens);
});

export const demoSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  refreshToken: string,
): Effect.fn.Return<SignInResult, Error | GoogleTokenError> {
  const tokens = yield* tokenRequest(env, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  if (!tokens.id_token)
    return yield* Effect.fail(new GoogleTokenError("Google did not return an ID token."));
  return yield* sealSignIn(env, userId, refreshToken, tokens);
});

const sealSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  refreshToken: string,
  tokens: GoogleTokens,
): Effect.fn.Return<SignInResult, Error | GoogleTokenError> {
  const claims = yield* verifyGoogleJwt(tokens.id_token!, clientId(env), googleKeys(env));
  const secretKey = yield* key(env, "seal");
  const sealed = yield* attempt(() =>
    new EncryptJWT({
      email: claims.email,
      refreshToken,
      clientId: clientId(env),
    })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(userId)
      .setIssuedAt()
      .encrypt(secretKey),
  );
  return {
    email: claims.email,
    name: claims.name ?? claims.email,
    picture: claims.picture ?? null,
    sealed,
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    granted: grantedServices(tokens.scope),
  };
});

export const refresh = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  sealed: string,
): Effect.fn.Return<
  { accessToken: string; expiresIn: number; idToken: string | null },
  Error | GoogleTokenError
> {
  const secretKey = yield* key(env, "seal");
  const { payload } = yield* attempt(() =>
    jwtDecrypt(sealed, secretKey, {
      subject: userId,
    }),
  );
  // A grant sealed for another client can't be refreshed: sign in again.
  if (payload.clientId !== clientId(env))
    return yield* Effect.fail(new GoogleTokenError("invalid_grant"));
  const refreshToken = yield* readRefreshToken(payload.refreshToken);
  const tokens = yield* tokenRequest(env, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return {
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    idToken: tokens.id_token ?? null,
  };
});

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
