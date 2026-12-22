import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { LedgerError } from "./store.ts";

export type SqlValue = string | number | null;
export type LedgerResult<A> = Effect.fn.Return<A, SqlError | LedgerError, SqlClient>;
export type QueryEffect<A> = Effect.Effect<A, SqlError | LedgerError, SqlClient>;
export const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(SqlClient, (sql) => sql.withTransaction(effect));
const values = S.decodeUnknownSync(S.Array(S.Struct({ value: S.String })));

const MIGRATIONS: readonly (readonly string[])[] = [
  [
    `CREATE TABLE ledger_accounts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      currency TEXT NOT NULL,
      institution TEXT,
      number TEXT,
      opening_minor INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      removed INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    )`,
    `CREATE TABLE ledger_categories (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      removed INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    )`,
    `CREATE TABLE ledger_imports (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      name TEXT NOT NULL,
      format TEXT NOT NULL,
      key TEXT NOT NULL UNIQUE,
      added INTEGER NOT NULL,
      duplicates INTEGER NOT NULL,
      batch TEXT NOT NULL,
      voided INTEGER NOT NULL DEFAULT 0
    )`,
    // What the bank said. A row from a statement is never updated but for `voided`, when its
    // import is undone; a manual one is the user's own, and changes through the change log.
    `CREATE TABLE ledger_lines (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL,
      booked_on TEXT NOT NULL,
      value_on TEXT,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL,
      description TEXT NOT NULL,
      counterparty TEXT,
      counterparty_account TEXT,
      reference TEXT,
      external_id TEXT,
      source TEXT NOT NULL,
      import_id TEXT,
      key TEXT UNIQUE,
      fingerprint TEXT NOT NULL,
      raw TEXT,
      voided INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX ledger_lines_by_day ON ledger_lines (booked_on, seq)`,
    `CREATE INDEX ledger_lines_by_account ON ledger_lines (account_id, booked_on, seq)`,
    `CREATE INDEX ledger_lines_by_import ON ledger_lines (import_id)`,
    // What someone decided about a line: one row for each.
    `CREATE TABLE ledger_layer (
      line_id TEXT PRIMARY KEY,
      merchant TEXT,
      category_id TEXT,
      note TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      search TEXT NOT NULL
    )`,
    `CREATE INDEX ledger_layer_by_category ON ledger_layer (category_id)`,
    `CREATE TABLE ledger_splits (
      line_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      category_id TEXT,
      amount_minor INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (line_id, position)
    )`,
    `CREATE INDEX ledger_splits_by_category ON ledger_splits (category_id)`,
    `CREATE TABLE ledger_batches (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      at INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      undoes TEXT
    )`,
    `CREATE INDEX ledger_batches_by_undoes ON ledger_batches (undoes)`,
    // Append-only: a row is never updated or deleted.
    `CREATE TABLE ledger_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      batch TEXT NOT NULL,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      before TEXT,
      after TEXT
    )`,
    `CREATE INDEX ledger_changes_by_batch ON ledger_changes (batch)`,
    `CREATE INDEX ledger_changes_by_target ON ledger_changes (target)`,
  ],
  [
    `ALTER TABLE ledger_layer ADD COLUMN paired_with TEXT`,
    `CREATE INDEX ledger_lines_by_amount ON ledger_lines (amount_minor, booked_on)`,
  ],
  [
    `CREATE TABLE ledger_rules (
      id TEXT PRIMARY KEY,
      match TEXT NOT NULL,
      effect TEXT NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    )`,
    `ALTER TABLE ledger_layer ADD COLUMN rule_id TEXT`,
  ],
  [
    // A bank connection. `session` and `remote` are the provider's names for the consent and
    // the account; `auth` holds a consent being given, until the bank sends the user back.
    `CREATE TABLE ledger_feeds (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      bank_name TEXT NOT NULL,
      bank_country TEXT NOT NULL,
      session TEXT NOT NULL,
      remote TEXT NOT NULL,
      remote_hash TEXT NOT NULL,
      valid_until INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      last_synced_at INTEGER,
      history_from TEXT,
      pending TEXT NOT NULL DEFAULT '[]'
    )`,
    `CREATE UNIQUE INDEX ledger_feeds_by_remote ON ledger_feeds (remote_hash)`,
  ],
  [
    // A proof's description. Its bytes are kept apart, by `sha256`, by whoever serves the ledger.
    `CREATE TABLE ledger_proofs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL UNIQUE,
      added_at INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      source TEXT NOT NULL,
      origin TEXT,
      removed INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE TABLE ledger_proof_links (
      line_id TEXT NOT NULL,
      proof_id TEXT NOT NULL,
      PRIMARY KEY (line_id, proof_id)
    )`,
    `CREATE INDEX ledger_proof_links_by_proof ON ledger_proof_links (proof_id)`,
    `ALTER TABLE ledger_layer ADD COLUMN proof_mark TEXT`,
  ],
  [
    // What a proof says, once read: its total, the day on it, who issued it.
    `ALTER TABLE ledger_proofs ADD COLUMN amount_minor INTEGER`,
    `ALTER TABLE ledger_proofs ADD COLUMN currency TEXT`,
    `ALTER TABLE ledger_proofs ADD COLUMN issued_on TEXT`,
    `ALTER TABLE ledger_proofs ADD COLUMN merchant TEXT`,
  ],
  [
    // Series the ledger found recurring that the user said aren't to be expected.
    `CREATE TABLE ledger_recurring_off (id TEXT PRIMARY KEY, name TEXT NOT NULL)`,
  ],
  [
    // Money owed between the workspace and someone, and the entries put on it.
    `CREATE TABLE ledger_tabs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      removed INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL
    )`,
    `ALTER TABLE ledger_layer ADD COLUMN tab_id TEXT`,
    `CREATE INDEX ledger_layer_by_tab ON ledger_layer (tab_id) WHERE tab_id IS NOT NULL`,
  ],
];

type Migration = Effect.Effect<void, SqlError, SqlClient>;

/**
 * Brings the database to this code's schema. Each Durable Object does it when it next wakes, so
 * a migration only adds: an object still on the last schema must keep working until then.
 */
export const migrateWith = Effect.fnUntraced(function* (atomic: (step: Migration) => Migration) {
  const sql = yield* SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
  const at = Number(
    values(yield* sql`SELECT value FROM ledger_meta WHERE key = 'schema'`)[0]?.value ?? 0,
  );
  for (let version = at; version < MIGRATIONS.length; version++)
    yield* atomic(
      Effect.gen(function* () {
        for (const statement of MIGRATIONS[version]!) yield* sql.unsafe(statement);
        yield* setMeta("schema", String(version + 1));
      }),
    );
});

export const migrate = migrateWith(transaction);

export const meta = Effect.fnUntraced(function* (key: string) {
  const sql = yield* SqlClient;
  return values(yield* sql`SELECT value FROM ledger_meta WHERE key = ${key}`)[0]?.value ?? null;
});

export const setMeta = Effect.fnUntraced(function* (key: string, value: string) {
  const sql = yield* SqlClient;
  yield* sql`INSERT INTO ledger_meta (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
});
