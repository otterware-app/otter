import { readableItems } from "@otter/shared/schema";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { MailProviderKind } from "@otter/contracts/mail";
import { linkedSettings } from "./route-input.ts";

export const ensureUser = Effect.fnUntraced(function* (user: {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
}) {
  const sql = yield* D1Client;
  yield* sql`INSERT INTO user (id, name, email, email_verified, image, created_at, updated_at)
    SELECT ${user.id}, ${user.name}, ${user.email}, ${Number(user.emailVerified)}, ${user.image ?? null}, ${Date.now()}, ${Date.now()} WHERE NOT EXISTS (SELECT 1 FROM deleted_identity WHERE user_id = ${user.id})
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email,
      email_verified=excluded.email_verified, image=excluded.image, updated_at=excluded.updated_at
    WHERE name IS NOT excluded.name OR email IS NOT excluded.email
      OR email_verified IS NOT excluded.email_verified OR image IS NOT excluded.image`;
});

export const provider = S.Literals(["gmail", "imap", "outlook"]);
const imap = S.NullOr(S.fromJsonString(linkedSettings));
const account = S.Struct({
  email: S.String,
  provider,
  imap,
  name: S.NullOr(S.String),
  picture: S.NullOr(S.String),
  displayName: S.NullOr(S.String),
  color: S.NullOr(S.String),
  customPicture: S.NullOr(S.String),
  aliasPictures: S.NullOr(S.fromJsonString(S.Json)),
});
const readAccounts = S.decodeUnknownEffect(readableItems(account));
const readServers = S.decodeUnknownEffect(readableItems(S.Struct({ imap })));
const readProviders = S.decodeUnknownEffect(S.Array(S.Struct({ provider })));
const readUsers = S.decodeUnknownEffect(readableItems(S.Struct({ userId: S.String })));

export const listAccounts = Effect.fnUntraced(function* (
  userId: string,
  providers: MailProviderKind[],
) {
  const sql = yield* D1Client;
  return yield* readAccounts(
    yield* sql`SELECT email,provider,imap,name,picture,display_name AS displayName,color,custom_picture AS customPicture,alias_pictures AS aliasPictures
 FROM linked_accounts WHERE user_id=${userId} AND ${sql.in("provider", providers)} ORDER BY linked_at ASC,email ASC`,
  );
});

export const imapServers = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;
  const rows = yield* readServers(
    yield* sql`SELECT imap FROM linked_accounts WHERE user_id=${userId} AND provider=${"imap"}`,
  );
  return new Set(
    rows.flatMap(({ imap }) =>
      imap ? [imap.imap, imap.smtp].map((s) => `${s.host.toLowerCase()}:${s.port}`) : [],
    ),
  );
});

export const linkedProvider = Effect.fnUntraced(function* (userId: string, email: string) {
  const sql = yield* D1Client;
  const [row] = yield* readProviders(
    yield* sql`SELECT provider FROM linked_accounts WHERE user_id=${userId} AND email=${email}`,
  );
  return row?.provider ?? null;
});

export const putAccount = Effect.fnUntraced(function* (
  userId: string,
  email: string,
  patch: Partial<Omit<typeof account.Type, "email">>,
) {
  const sql = yield* D1Client;
  const { imap, displayName, customPicture, aliasPictures, ...rest } = patch;
  const fields = {
    ...rest,
    ...(imap !== undefined && { imap: JSON.stringify(imap) }),
    ...(displayName !== undefined && { display_name: displayName }),
    ...(customPicture !== undefined && { custom_picture: customPicture }),
    ...(aliasPictures !== undefined && {
      alias_pictures: aliasPictures === null ? null : JSON.stringify(aliasPictures),
    }),
  };
  const insert = sql`INSERT INTO linked_accounts ${sql.insert({ user_id: userId, email, ...fields, linked_at: Date.now() })} ON CONFLICT(user_id,email)`;
  yield* Object.keys(fields).length
    ? sql`${insert} DO UPDATE SET ${sql.update(fields)}`
    : sql`${insert} DO NOTHING`;
});

export const deleteAccount = Effect.fnUntraced(function* (
  userId: string,
  email: string,
  providers: MailProviderKind[],
) {
  const sql = yield* D1Client;
  const removed =
    yield* sql`DELETE FROM linked_accounts WHERE user_id=${userId} AND email=${email} AND ${sql.in("provider", providers)} RETURNING email`;
  return removed.length > 0;
});

export const usersWithMailbox = Effect.fnUntraced(function* (
  email: string,
  provider: "gmail" | "outlook",
) {
  const sql = yield* D1Client;
  const rows = yield* readUsers(
    yield* sql`SELECT user_id AS userId FROM linked_accounts WHERE email=${email} AND provider=${provider}`,
  );
  return rows.map((row) => row.userId);
});
