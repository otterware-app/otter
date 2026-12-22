import { SqliteClient } from "@effect/sql-sqlite-do";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { readableItems } from "@otter/shared/schema";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";

import { attempt } from "@otter/shared/effects";
/**
 * The account's store (contracts' agent-sync.ts: preferences, mailboxes, agents and chats), in its
 * UserHub's SQLite: an entry per
 * key, numbered by the write that last changed it, so a device takes what changed since its last
 * number. Agents' secrets are sealed with a key only the relay holds: storage alone can't reveal
 * them, and the relay opens them for the account's own devices.
 */

import {
  AGENT_SYNC_PAGE,
  applyMutation,
  mailboxKey,
  prefKey,
  prefixEnd,
  type AgentChange,
  type AgentMutation,
  type AgentStore,
  type AgentSyncRequest,
  type AgentSyncResponse,
  type MailboxRecord,
} from "@otter/contracts/agent-sync";
import { EncryptJWT, jwtDecrypt } from "jose";

import { derivedKey } from "./keys.ts";

const PAGE_BYTES = 2_000_000;

const sealKey = (secret: string) => derivedKey(secret, "otter agent secrets");

const seal = Effect.fnUntraced(function* (
  secret: string,
  userId: string,
  value: string,
): Effect.fn.Return<string, Error> {
  const secretKey = yield* sealKey(secret);
  return yield* attempt(() =>
    new EncryptJWT({ value })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setSubject(userId)
      .encrypt(secretKey),
  );
});

const open = Effect.fnUntraced(function* (
  secret: string,
  userId: string,
  sealed: string,
): Effect.fn.Return<string | null, Error> {
  return yield* Effect.gen(function* () {
    const secretKey = yield* sealKey(secret);
    const { payload } = yield* attempt(() =>
      jwtDecrypt(sealed, secretKey, {
        subject: userId,
      }),
    );
    return typeof payload.value === "string" ? payload.value : null;
  }).pipe(Effect.orElseSucceed(() => null));
});

const isSecret = (key: string) => key.startsWith("secret/");

const readNumber = S.decodeUnknownEffect(S.Array(S.Struct({ value: S.Number })));
const readKeys = S.decodeUnknownEffect(S.Array(S.Struct({ key: S.String })));
const valueRow = S.Struct({ value: S.NullOr(S.fromJsonString(S.Json)) });
const readValues = S.decodeUnknownEffect(S.Array(valueRow));
const readChange = S.decodeUnknownEffect(
  S.Struct({ ...valueRow.fields, key: S.String, version: S.Number }),
);

export class AgentData {
  private readonly sql: SqliteClient.SqliteClient;
  constructor(
    storage: DurableObjectStorage,
    private readonly secret: string,
  ) {
    this.sql = ManagedRuntime.make(SqliteClient.layer({ storage })).runSync(
      SqliteClient.SqliteClient,
    );
  }
  initialize() {
    return this.sql`
      CREATE TABLE IF NOT EXISTS agent_data (key TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT);
      CREATE INDEX IF NOT EXISTS agent_data_version ON agent_data (version);
      CREATE TABLE IF NOT EXISTS agent_clients (id TEXT PRIMARY KEY, last INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `;
  }
  head() {
    return Effect.gen({ self: this }, function* () {
      const [row] = yield* readNumber(
        yield* this.sql`SELECT value FROM agent_state WHERE key = 'head'`,
      );
      return row?.value ?? 0;
    });
  }
  private store(version: number): AgentStore<Error> {
    const sql = this.sql;
    const range = Effect.fnUntraced(function* (prefix: string) {
      const rows = yield* readKeys(
        yield* sql`SELECT key FROM agent_data WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}`,
      );
      return rows.map((row) => row.key);
    });
    return {
      get: Effect.fnUntraced(function* (key: string) {
        const [row] = yield* readValues(
          yield* sql`SELECT value FROM agent_data WHERE key = ${key}`,
        );
        return row?.value;
      }),
      set: Effect.fnUntraced(function* (key: string, value: unknown) {
        version += 1;
        yield* sql`INSERT INTO agent_data (key, version, value) VALUES (${key}, ${version}, ${value === null ? null : JSON.stringify(value)})
 ON CONFLICT(key) DO UPDATE SET version = excluded.version, value = excluded.value`;
        yield* sql`INSERT INTO agent_state (key, value) VALUES ('head', ${version}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
      }),
      turns: Effect.fnUntraced(function* (chat: string) {
        const prefix = `turn/${chat}/`;
        const rows = yield* readValues(
          yield* sql`SELECT value FROM agent_data WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}`,
        );
        return rows.map((row) => row.value);
      }),
      removeTurns(chat) {
        const prefix = `turn/${chat}/`;
        return sql`DELETE FROM agent_data WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}`.pipe(
          Effect.asVoid,
        );
      },
      deviceKeys: (agent) => range(`agent-device/${agent}/`),
      secretKeys: (agent) => range(`secret/${agent}/`),
    };
  }

  /** The secrets sealed before anything is written: the writes themselves don't wait. */
  private sealed(userId: string, mutation: AgentMutation) {
    return Effect.gen({ self: this }, function* () {
      if (mutation.op !== "secret.set" || mutation.value === null) return mutation;
      return { ...mutation, value: yield* seal(this.secret, userId, mutation.value) };
    });
  }

  sync(userId: string, request: AgentSyncRequest): Effect.Effect<AgentSyncResponse, Error> {
    return Effect.gen({ self: this }, function* () {
      const sql = this.sql;
      const last = Effect.gen(function* () {
        const [row] = yield* readNumber(
          yield* sql`SELECT last AS value FROM agent_clients WHERE id = ${request.client}`,
        );
        return row?.value ?? 0;
      });
      const applied = yield* last;
      const fresh = request.mutations.filter((m) => m.id > applied);
      const sealed = yield* Effect.forEach(fresh, (m) => this.sealed(userId, m.mutation), {
        concurrency: 6,
      });
      // Sealing waited: another request may have applied some of these since.
      const { lastMutationId, rows, head } = yield* sql.withTransaction(
        Effect.gen({ self: this }, function* () {
          const already = yield* last;
          const store = this.store(yield* this.head());
          for (const [i, m] of fresh.entries())
            if (m.id > already) yield* applyMutation(store, sealed[i]);
          const newest = Math.max(already, ...request.mutations.map((m) => m.id));
          if (newest > already)
            yield* sql`INSERT INTO agent_clients (id,last) VALUES (${request.client},${newest}) ON CONFLICT(id) DO UPDATE SET last=excluded.last`;
          const lastMutationId = yield* last;
          const rows =
            yield* sql`SELECT key, version, value FROM agent_data WHERE version > ${request.since} ORDER BY version LIMIT ${AGENT_SYNC_PAGE + 1}`;
          return { lastMutationId, rows, head: yield* this.head() };
        }),
      );
      const changes: AgentChange[] = [];
      let size = 0;
      let version = request.since;
      for (const row of rows.slice(0, AGENT_SYNC_PAGE)) {
        if (changes.length && size > PAGE_BYTES) break;
        const change = yield* readChange(row);
        const { key } = change;
        size += key.length + (typeof row.value === "string" ? row.value.length : 4);
        let value = change.value;
        if (isSecret(key) && typeof value === "string")
          value = yield* open(this.secret, userId, value);
        changes.push({ key, value });
        version = change.version;
      }
      const more = changes.length < rows.length;
      return {
        version: more ? version : Math.max(version, head),
        lastMutationId,
        changes,
        more,
      };
    });
  }

  /** What the relay kept apart before the store held everything, once: see `oldAccountData`. */
  importAccount(mutations: AgentMutation[]) {
    return this.sql.withTransaction(
      Effect.gen({ self: this }, function* () {
        if (yield* this.importedAccount()) return;
        const store = this.store(yield* this.head());
        for (const mutation of mutations) {
          const key =
            mutation.op === "pref.set"
              ? prefKey(mutation.name)
              : mutation.op === "mailbox.add"
                ? mailboxKey(mutation.mailbox.email)
                : null;
          if (key && (yield* store.get(key)) === undefined) yield* applyMutation(store, mutation);
        }
        yield* this.sql`INSERT INTO agent_state (key,value) VALUES ('account-imported',1)`;
      }),
    );
  }
  importedAccount() {
    return this.sql`SELECT 1 FROM agent_state WHERE key='account-imported'`.pipe(
      Effect.map((rows) => rows.length > 0),
    );
  }
  preference(name: string) {
    return Effect.gen({ self: this }, function* () {
      const store = this.store(yield* this.head());
      const value = yield* store.get(prefKey(name));
      return typeof value === "string" ? value : undefined;
    });
  }
}
const nullable = S.NullOr(S.String);
const mailboxRows = S.Array(
  S.Struct({
    email: S.String,
    provider: S.String,
    imap: S.NullOr(S.fromJsonString(S.Json)),
    name: nullable,
    picture: nullable,
    display_name: nullable,
    color: nullable,
    custom_picture: nullable,
    alias_pictures: S.NullOr(S.fromJsonString(S.Json)),
    linked_at: S.Number,
  }),
);
export const readMailboxes = S.decodeUnknownEffect(mailboxRows);
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown) => (object(value) ? value : {});
// Import these opaque fields once, including formats used by other app versions.
const settings = S.decodeUnknownOption(
  S.declare((value): value is NonNullable<MailboxRecord["imap"]> => object(value)),
);
const pictures = S.decodeUnknownOption(
  S.declare((value): value is NonNullable<MailboxRecord["aliasPictures"]> => object(value)),
);
const senders = S.decodeUnknownOption(readableItems(S.String));
const hasAddress = S.is(S.Struct({ address: S.String }));
const aliases = S.decodeUnknownOption(
  readableItems(
    S.declare((value): value is NonNullable<MailboxRecord["aliasMailboxes"]>[number] =>
      hasAddress(value),
    ),
  ),
);
/**
 * The account's preferences document (D1 `preferences`: sections each device replaced whole) and
 * its mailboxes' profiles (D1 `linked_accounts`), as the store's entries.
 */
export function oldAccountData(
  preferences: S.Json,
  mailboxes: typeof mailboxRows.Type,
): AgentMutation[] {
  const old = record(preferences);
  const mutations: AgentMutation[] = [];
  const pref = (name: string, value: unknown) => {
    if (value !== undefined && value !== null) mutations.push({ op: "pref.set", name, value });
  };
  for (const [key, value] of Object.entries(record(old.settings))) pref(`settings:${key}`, value);
  if (typeof old.usage === "boolean") pref("settings:usageAnalytics", old.usage);
  if (Array.isArray(old.keybindings)) pref("keybindings", old.keybindings);
  for (const [key, value] of Object.entries(record(old.ui)))
    if (typeof value === "string") pref(key, value);
  const signatures = record(old.signatures);
  const sendAs = record(old.sendAs);
  const aliasMailboxes = record(old.aliasMailboxes);
  for (const row of mailboxes) {
    const email = row.email.toLowerCase();
    const provider = row.provider === "imap" || row.provider === "outlook" ? row.provider : "gmail";
    const signature = signatures[email];
    const fields: Partial<MailboxRecord> = {
      imap: Option.getOrUndefined(settings(row.imap)),
      name: row.name ?? undefined,
      picture: row.picture ?? undefined,
      displayName: row.display_name ?? undefined,
      color: row.color ?? undefined,
      customPicture: row.custom_picture ?? undefined,
      aliasPictures: Option.getOrUndefined(pictures(row.alias_pictures)),
      ...(provider !== "gmail" && typeof signature === "string" && signature && { signature }),
      ...(provider === "imap" && {
        sendAs: Option.getOrUndefined(senders(sendAs[email])),
        aliasMailboxes: Option.getOrUndefined(aliases(aliasMailboxes[email])),
      }),
    };
    mutations.push({
      op: "mailbox.add",
      mailbox: {
        ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
        email,
        provider,
        addedAt: row.linked_at,
      },
    });
  }
  return mutations;
}
