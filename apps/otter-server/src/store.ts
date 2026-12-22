import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import type { MailProviderKind } from "@otter/contracts/mail";
import type { RelayAccount } from "@otter/contracts/relay";

import * as schema from "./schema.ts";

const { linkedAccounts } = schema;

export type Db = DrizzleD1Database<typeof schema>;

export const openDb = (d1: D1Database): Db => drizzle(d1, { schema, casing: "snake_case" });

export const ensureUser = Effect.fnUntraced(function* (
  db: D1Database,
  user: { id: string; name: string; email: string; emailVerified: boolean; image?: string | null },
): Effect.fn.Return<void, Error> {
  yield* attempt(() =>
    db
      .prepare(`INSERT INTO user (id, name, email, email_verified, image, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deleted_identity WHERE user_id = ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email,
      email_verified=excluded.email_verified, image=excluded.image, updated_at=excluded.updated_at
    WHERE name IS NOT excluded.name OR email IS NOT excluded.email
      OR email_verified IS NOT excluded.email_verified OR image IS NOT excluded.image`)
      .bind(
        user.id,
        user.name,
        user.email,
        Number(user.emailVerified),
        user.image ?? null,
        Date.now(),
        Date.now(),
        user.id,
      )
      .run(),
  );
});

const accountFields = {
  email: linkedAccounts.email,
  provider: linkedAccounts.provider,
  imap: linkedAccounts.imap,
  // Only for builds from before mailboxes were records in the account's store, which read and
  // write them here and would clear their own copies without them. Dropped with the columns.
  name: linkedAccounts.name,
  picture: linkedAccounts.picture,
  displayName: linkedAccounts.displayName,
  color: linkedAccounts.color,
  customPicture: linkedAccounts.customPicture,
  aliasPictures: linkedAccounts.aliasPictures,
};

export const listAccounts = Effect.fnUntraced(function* (
  db: Db,
  userId: string,
  providers: MailProviderKind[],
): Effect.fn.Return<RelayAccount[], Error> {
  return yield* attempt(() =>
    db
      .select(accountFields)
      .from(linkedAccounts)
      .where(and(eq(linkedAccounts.userId, userId), inArray(linkedAccounts.provider, providers)))
      .orderBy(asc(linkedAccounts.linkedAt), asc(linkedAccounts.email)),
  );
});

export const imapServers = Effect.fnUntraced(function* (
  db: Db,
  userId: string,
): Effect.fn.Return<Set<string>, Error> {
  const rows = yield* attempt(() =>
    db
      .select({ imap: linkedAccounts.imap })
      .from(linkedAccounts)
      .where(and(eq(linkedAccounts.userId, userId), eq(linkedAccounts.provider, "imap"))),
  );
  return new Set(
    rows.flatMap(({ imap }) =>
      imap ? [imap.imap, imap.smtp].map((s) => `${s.host.toLowerCase()}:${s.port}`) : [],
    ),
  );
});

export const linkedProvider = Effect.fnUntraced(function* (
  db: Db,
  userId: string,
  email: string,
): Effect.fn.Return<MailProviderKind | null, Error> {
  const [row] = yield* attempt(() =>
    db
      .select({ provider: linkedAccounts.provider })
      .from(linkedAccounts)
      .where(and(eq(linkedAccounts.userId, userId), eq(linkedAccounts.email, email))),
  );
  return row?.provider ?? null;
});

export type AccountPatch = Partial<
  Omit<typeof linkedAccounts.$inferInsert, "userId" | "email" | "linkedAt">
>;

export const putAccount = Effect.fnUntraced(function* (
  db: Db,
  userId: string,
  email: string,
  patch: AccountPatch,
): Effect.fn.Return<void, Error> {
  const insert = db
    .insert(linkedAccounts)
    .values({ userId, email, ...patch, linkedAt: new Date() });
  yield* attempt(() =>
    Object.keys(patch).length > 0
      ? insert.onConflictDoUpdate({
          target: [linkedAccounts.userId, linkedAccounts.email],
          set: patch,
        })
      : insert.onConflictDoNothing(),
  );
});

export const deleteAccount = Effect.fnUntraced(function* (
  db: Db,
  userId: string,
  email: string,
  providers: MailProviderKind[],
): Effect.fn.Return<boolean, Error> {
  const removed = yield* attempt(() =>
    db
      .delete(linkedAccounts)
      .where(
        and(
          eq(linkedAccounts.userId, userId),
          eq(linkedAccounts.email, email),
          inArray(linkedAccounts.provider, providers),
        ),
      )
      .returning({ email: linkedAccounts.email }),
  );
  return removed.length > 0;
});

/**
 * Everyone who linked this address with `provider`, Gmail or Outlook
 * (normally one Otter account). An IMAP mailbox at the same address doesn't
 * count: linking it proved nothing.
 */
export const usersWithMailbox = Effect.fnUntraced(function* (
  db: Db,
  email: string,
  provider: "gmail" | "outlook",
): Effect.fn.Return<string[], Error> {
  const rows = yield* attempt(() =>
    db
      .select({ userId: linkedAccounts.userId })
      .from(linkedAccounts)
      .where(and(eq(linkedAccounts.email, email), eq(linkedAccounts.provider, provider))),
  );
  return rows.map((row) => row.userId);
});
