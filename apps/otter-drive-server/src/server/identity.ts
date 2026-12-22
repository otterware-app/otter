import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { decodeFirst } from "./database";
import type { Env } from "./types";

const UserIdRow = S.Struct({ userId: S.String });

const readEvents = S.decodeUnknownOption(S.Record(recordKey, S.Unknown));

const keys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function otterKeys(env: Env) {
  const url = `${env.OTTER_AUTH_URL}/jwks`;
  let value = keys.get(url);
  if (!value) {
    value = createRemoteJWKSet(new URL(url));
    keys.set(url, value);
  }
  return value;
}

const verify = Effect.fnUntraced(function* (env: Env, token: string, maxTokenAge?: string) {
  return (yield* attempt(() =>
    jwtVerify(token, otterKeys(env), {
      // Existing Mail sessions may send a final logout during issuer cutover.
      // Keys always come from the configured Accounts service, never the token.
      issuer:
        env.OTTER_AUTH_URL === "https://accounts.otterware.app/v1/auth"
          ? [env.OTTER_AUTH_URL, "https://relay.mail.otterware.app/v1/auth"]
          : env.OTTER_AUTH_URL,
      audience: "otter-drive",
      algorithms: ["RS256"],
      clockTolerance: 5,
      ...(maxTokenAge ? { maxTokenAge } : {}),
    }),
  )).payload;
});

export const identityRequest = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
): Effect.fn.Return<Response, Error | SqlError, D1Client> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const verified = yield* Effect.gen(function* () {
    const sql = yield* D1Client;

    if (path.endsWith("/logout")) {
      const form = yield* attempt(() => request.formData());
      const token = form.get("logout_token");
      if (typeof token !== "string") return new Response(null, { status: 400 });
      const claims = yield* verify(env, token, "2 minutes");
      const events = Option.getOrUndefined(readEvents(claims.events));
      if (
        !claims.sub ||
        typeof claims.sid !== "string" ||
        !claims.jti ||
        claims.nonce !== undefined ||
        !events?.["http://schemas.openid.net/event/backchannel-logout"]
      )
        return new Response(null, { status: 400 });
      const results = yield* sql.batch([
        sql`DELETE FROM otter_logout_token WHERE expiresAt < ${Date.now()}`,
        sql`INSERT OR IGNORE INTO otter_logout_token (id, expiresAt) VALUES (${claims.jti}, ${Date.now() + 180_000}) RETURNING id`,
      ]);
      if (!results[1].length) return new Response(null, { status: 400 });
      yield* sql`DELETE FROM session WHERE otterSessionId = ${claims.sid} AND userId IN (SELECT userId FROM account WHERE providerId = 'otter' AND accountId = ${claims.sub})`;
      return new Response(null, { status: 204 });
    }
    if (!path.endsWith("/delete")) return new Response(null, { status: 404 });
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return new Response(null, { status: 401 });
    const claims = yield* verify(env, token, "90 seconds");
    if (claims.event !== "otter.account.delete" || !claims.sub || !claims.jti || !claims.exp)
      return new Response(null, { status: 400 });
    return claims.sub;
  }).pipe(Effect.catch(() => Effect.succeed(new Response(null, { status: 401 }))));
  return typeof verified === "string" ? yield* deleteIdentity(verified) : verified;
});

/** D1 executes the guard, tombstone, and deletion as one transaction. */
export const deleteIdentity = Effect.fnUntraced(function* (
  subject: string,
): Effect.fn.Return<Response, Error | SqlError, D1Client> {
  const sql = yield* D1Client;

  const account =
    yield* sql`SELECT userId FROM account WHERE providerId = 'otter' AND accountId = ${subject}`.pipe(
      decodeFirst(UserIdRow),
    );
  if (!account) return new Response(null, { status: 204 });
  const result = yield* sql.batch([
    sql`INSERT OR IGNORE INTO otter_identity_deleted(subject,deletedAt)
      SELECT ${subject},${new Date().toISOString()} WHERE NOT EXISTS(SELECT 1 FROM artifact WHERE owner_user_id=${account.userId})
      AND NOT EXISTS(SELECT 1 FROM folder WHERE owner_user_id=${account.userId} AND kind='shared')`,
    sql`DELETE FROM folder WHERE owner_user_id=${account.userId} AND EXISTS(SELECT 1 FROM otter_identity_deleted WHERE subject=${subject})`,
    sql`DELETE FROM apikey WHERE referenceId=${account.userId} AND EXISTS(SELECT 1 FROM otter_identity_deleted WHERE subject=${subject})`,
    sql`DELETE FROM user WHERE id=${account.userId} AND EXISTS(SELECT 1 FROM otter_identity_deleted WHERE subject=${subject}) RETURNING id`,
  ]);
  if (!result[3].length)
    return Response.json(
      {
        message:
          "Delete your Drive documents and shared drives before deleting your Otter account. Shared drives with collaborators must first be transferred to another owner.",
      },
      { status: 409 },
    );
  return new Response(null, { status: 204 });
});
