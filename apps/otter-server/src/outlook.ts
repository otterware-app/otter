import { signInError } from "./input-errors.ts";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
// Microsoft rotates refresh tokens: return the resealed replacement to the browser after each refresh.

import type { OutlookSignInResult, OutlookTokenResponse } from "@otter/contracts/relay";
import {
  MICROSOFT_AUTHORITY,
  grantedServices,
  assertSharedMailGranted,
  outlookScopes,
  parseServices,
  type ResourceKind,
  type SharedMailAccess,
} from "@otter/contracts";
import { base64url, EncryptJWT, jwtDecrypt, jwtVerify, SignJWT } from "jose";

import { popupPage, requestTokens } from "./gmail.ts";
import { derivedKey } from "./keys.ts";
import type { Env } from "./env.ts";

const tokenUrl = (env: Env) => env.MICROSOFT_TOKEN_URL || `${MICROSOFT_AUTHORITY}/token`;
const meUrl = (env: Env) =>
  `${env.MICROSOFT_GRAPH_URL || "https://graph.microsoft.com"}/v1.0/me?$select=mail,userPrincipalName,displayName`;

export const callbackUrl = (env: Env) => `${env.BETTER_AUTH_URL}/v1/outlook/callback`;

export const configured = (env: Env) =>
  Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET);

const key = (env: Env, purpose: "state" | "seal" | "push") =>
  derivedKey(env.BETTER_AUTH_SECRET, `otter-mail outlook ${purpose}`);

export const parseSharedMail = (value: unknown) =>
  value === "address" || value === "directory" ? value : undefined;

export const authorizeUrl = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  loginHint?: string,
  services?: ResourceKind[],
  sharedMail?: SharedMailAccess,
): Effect.fn.Return<string, Error> {
  // The code's exchange must ask for the same scopes, and every refresh after it.
  const secretKey = yield* key(env, "state");
  const state = yield* attempt(() =>
    new SignJWT({ services, sharedMail })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(userId)
      .setExpirationTime("10m")
      .sign(secretKey),
  );
  const url = new URL(`${MICROSOFT_AUTHORITY}/authorize`);
  url.search = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID!,
    redirect_uri: callbackUrl(env),
    response_type: "code",
    response_mode: "query",
    scope: outlookScopes(services, sharedMail).join(" "),
    prompt: "select_account",
    state,
    ...(loginHint ? { login_hint: loginHint } : {}),
  }).toString();
  return url.toString();
});

export const readState = Effect.fnUntraced(function* (
  env: Env,
  state: string,
): Effect.fn.Return<
  { userId: string; services?: ResourceKind[]; sharedMail?: SharedMailAccess },
  Error
> {
  const secretKey = yield* key(env, "state");
  const { payload } = yield* attempt(() => jwtVerify(state, secretKey, { algorithms: ["HS256"] }));
  return {
    userId: payload.sub!,
    services: parseServices(payload.services),
    sharedMail: parseSharedMail(payload.sharedMail),
  };
});

const tokenRequest = Effect.fnUntraced(function* (
  env: Env,
  params: Record<string, string>,
  services?: ResourceKind[],
  sharedMail?: SharedMailAccess,
) {
  if (!configured(env)) return yield* Effect.fail(new MicrosoftTokenError("missing_client_secret"));
  return yield* requestTokens(
    tokenUrl(env),
    {
      client_id: env.MICROSOFT_CLIENT_ID!,
      client_secret: env.MICROSOFT_CLIENT_SECRET!,
      scope: outlookScopes(services, sharedMail).join(" "),
      ...params,
    },
    (message) => new MicrosoftTokenError(message),
  );
});
export class MicrosoftTokenError extends Data.TaggedError("MicrosoftTokenError")<{
  message: string;
}> {
  constructor(message: string) {
    super({ message });
    this.name = "Error";
  }
  get revoked() {
    return this.message === "invalid_grant" || this.message === "interaction_required";
  }
}

const seal = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  email: string,
  refreshToken: string,
  services?: ResourceKind[],
  sharedMail?: SharedMailAccess,
) {
  const secretKey = yield* key(env, "seal");
  return yield* attempt(() =>
    new EncryptJWT({ email, refreshToken, services, sharedMail })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(userId)
      .setIssuedAt()
      .encrypt(secretKey),
  );
});

export const completeSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  code: string,
  services?: ResourceKind[],
  sharedMail?: SharedMailAccess,
): Effect.fn.Return<OutlookSignInResult, Error | MicrosoftTokenError> {
  const tokens = yield* tokenRequest(
    env,
    { grant_type: "authorization_code", code, redirect_uri: callbackUrl(env) },
    services,
    sharedMail,
  );
  yield* evaluate(() => assertSharedMailGranted(sharedMail, tokens.scope));
  return yield* sealSignIn(env, userId, tokens, services, sharedMail);
});

export const demoSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  refreshToken: string,
): Effect.fn.Return<OutlookSignInResult, Error | MicrosoftTokenError> {
  const tokens = yield* tokenRequest(env, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  return yield* sealSignIn(env, userId, {
    ...tokens,
    refresh_token: tokens.refresh_token ?? refreshToken,
  });
});

const sealSignIn = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  tokens: { access_token: string; expires_in: number; refresh_token?: string; scope?: string },
  services?: ResourceKind[],
  sharedMail?: SharedMailAccess,
): Effect.fn.Return<OutlookSignInResult, Error | MicrosoftTokenError> {
  if (!tokens.refresh_token) {
    return yield* Effect.fail(new MicrosoftTokenError("Microsoft did not return a refresh token."));
  }
  const response = yield* attempt((signal) =>
    fetch(meUrl(env), {
      signal,
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    }),
  );
  if (!response.ok)
    return yield* Effect.fail(new Error(`Microsoft Graph answered HTTP ${response.status}`));
  const value = yield* attempt(() => response.json());
  const me = yield* readProfile(value).pipe(
    Effect.mapError((error) => signInError(error.issue, value)),
  );
  const email = (me.mail || me.userPrincipalName || "").trim().toLowerCase();
  if (!email.includes("@"))
    return yield* Effect.fail(new Error("Microsoft didn't say which mailbox signed in."));
  return {
    email,
    name: me.displayName?.trim() || email,
    sealed: yield* seal(env, userId, email, tokens.refresh_token, services, sharedMail),
    sharedMail,
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    granted: grantedServices(tokens.scope),
  };
});

const readProfile = S.decodeUnknownEffect(
  S.Struct({
    mail: S.optional(S.NullOr(S.String)),
    userPrincipalName: S.optional(S.NullOr(S.String)),
    displayName: S.optional(S.NullOr(S.String)),
  }),
  { errors: "all" },
);
const readGrant = S.decodeUnknownEffect(S.Struct({ email: S.String, refreshToken: S.String }));
export const refresh = Effect.fnUntraced(function* (
  env: Env,
  userId: string,
  sealed: string,
): Effect.fn.Return<OutlookTokenResponse, Error | MicrosoftTokenError> {
  const secretKey = yield* key(env, "seal");
  const { payload } = yield* attempt(() => jwtDecrypt(sealed, secretKey, { subject: userId }));
  const grant = yield* readGrant(payload);
  const services = parseServices(payload.services);
  const sharedMail = parseSharedMail(payload.sharedMail);
  const tokens = yield* tokenRequest(
    env,
    { grant_type: "refresh_token", refresh_token: grant.refreshToken },
    services,
    sharedMail,
  );
  return {
    accessToken: tokens.access_token,
    expiresIn: tokens.expires_in,
    idToken: tokens.id_token ?? null,
    sealed: tokens.refresh_token
      ? yield* seal(env, userId, grant.email, tokens.refresh_token, services, sharedMail)
      : sealed,
  };
});

export function popupResponse(env: Env, message: { result?: OutlookSignInResult; error?: string }) {
  return popupPage(env, "outlook", message);
}

export const notificationUrl = (env: Env, email: string) =>
  `${env.BETTER_AUTH_URL}/push/outlook/${encodeURIComponent(email)}`;

const pushKey = Effect.fnUntraced(function* (env: Env) {
  const secretKey = yield* key(env, "push");
  return yield* attempt(() =>
    crypto.subtle.importKey("raw", secretKey, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]),
  );
});

/**
 * The secret a mailbox's subscriptions hand Graph, which Graph sends back
 * with each notification: an HMAC of the address (43 characters; Graph
 * allows 128), so only Graph, told by a device that linked the mailbox, can
 * send one.
 */
export const clientState = Effect.fnUntraced(function* (
  env: Env,
  email: string,
): Effect.fn.Return<string, Error> {
  const data = new TextEncoder().encode(email.toLowerCase());
  const secretKey = yield* pushKey(env);
  return base64url.encode(
    new Uint8Array(yield* attempt(() => crypto.subtle.sign("HMAC", secretKey, data))),
  );
});

export const checkClientState = Effect.fnUntraced(function* (
  env: Env,
  email: string,
  state: string,
): Effect.fn.Return<boolean, Error> {
  let signature: Uint8Array;
  try {
    signature = base64url.decode(state);
  } catch {
    return false;
  }
  const data = new TextEncoder().encode(email.toLowerCase());
  const secretKey = yield* pushKey(env);
  return yield* attempt(() => crypto.subtle.verify("HMAC", secretKey, signature, data));
});
