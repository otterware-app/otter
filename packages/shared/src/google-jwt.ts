import { attempt } from "./effects.ts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export interface GoogleClaims extends JWTPayload {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const keySets = new Map<string, JWTVerifyGetKey>();

/** Signing keys published at `url`, fetched and cached (and refetched on rotation) by jose. */
export function remoteKeys(url: string): JWTVerifyGetKey {
  let keys = keySets.get(url);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(url));
    keySets.set(url, keys);
  }
  return keys;
}

/** The token is malformed, forged, expired, meant for someone else, or lacks a verified email. */
export class InvalidTokenError extends Data.TaggedError("InvalidTokenError")<{ message: string }> {
  constructor(message: string) {
    super({ message });
  }
}

/**
 * Checks the signature, issuer, audience and lifetime, and that Google
 * verified the email address. Returns the claims, with the address lowercased.
 */
export const verifyGoogleJwtEffect = Effect.fnUntraced(function* (
  token: string,
  audience: string | string[],
  keys: JWTVerifyGetKey,
): Effect.fn.Return<GoogleClaims & { email: string }, Error | InvalidTokenError> {
  const { payload: claims } = yield* attempt(() =>
    jwtVerify<GoogleClaims>(token, keys, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp"],
      clockTolerance: 60,
    }),
  ).pipe(
    Effect.mapError((err) =>
      err instanceof errors.JOSEError ? new InvalidTokenError(err.code) : err,
    ),
  );
  if (!claims.email || claims.email_verified !== true) {
    return yield* Effect.fail(new InvalidTokenError("ERR_EMAIL_NOT_VERIFIED"));
  }
  return { ...claims, email: claims.email.toLowerCase() };
});
export const verifyGoogleJwt = (...args: Parameters<typeof verifyGoogleJwtEffect>) =>
  Effect.runPromise(verifyGoogleJwtEffect(...args));
