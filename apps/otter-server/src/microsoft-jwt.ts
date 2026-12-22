import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { MICROSOFT_CONSUMER_TENANT } from "@otter/contracts";
import { errors, jwtVerify, type JWTVerifyGetKey } from "jose";

import { InvalidTokenError } from "@otter/shared/google-jwt";

const microsoftClaims = S.Struct({
  tid: S.String,
  preferred_username: S.optional(S.NullOr(S.String)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  email: S.optional(S.NullOr(S.String)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  xms_edov: S.optional(S.NullOr(S.Boolean)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
const read = S.decodeUnknownOption(microsoftClaims);
type MicrosoftClaims = typeof microsoftClaims.Type;

export const MICROSOFT_JWKS_URL = "https://login.microsoftonline.com/common/discovery/v2.0/keys";

/**
 * Checks the signature, audience and lifetime, and that the issuer is
 * Microsoft's for the token's own tenant (`common` signs in every tenant, so
 * there is no single issuer to expect).
 */
export const verifyMicrosoftJwt = Effect.fnUntraced(function* (
  token: string,
  audience: string | string[],
  keys: JWTVerifyGetKey,
): Effect.fn.Return<MicrosoftClaims, Error | InvalidTokenError> {
  const { payload } = yield* attempt(() =>
    jwtVerify(token, keys, {
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["iss", "tid", "exp"],
      clockTolerance: 60,
    }),
  ).pipe(
    Effect.mapError((err) =>
      err instanceof errors.JOSEError ? new InvalidTokenError(err.code) : err,
    ),
  );
  const claims = Option.getOrUndefined(read(payload));
  if (!claims || payload.iss !== `https://login.microsoftonline.com/${claims.tid}/v2.0`) {
    return yield* Effect.fail(new InvalidTokenError("ERR_JWT_CLAIM_VALIDATION_FAILED"));
  }
  return claims;
});

/**
 * Whether the verified token proves its holder signed in to `email`. Its
 * `preferred_username` (the sign-in name: a work account's UPN, which must
 * be on a domain its tenant verified) does. Its `email` is the account's
 * mail attribute, which a tenant's admin can set to any address, so it only
 * counts for personal accounts (Microsoft checked it) or when `xms_edov`
 * says the tenant owns the address's domain.
 */
export function provesMailbox(claims: MicrosoftClaims, email: string): boolean {
  const address = email.toLowerCase();
  if (claims.preferred_username?.toLowerCase() === address) return true;
  const trusted = claims.tid === MICROSOFT_CONSUMER_TENANT || claims.xms_edov === true;
  return trusted && claims.email?.toLowerCase() === address;
}
