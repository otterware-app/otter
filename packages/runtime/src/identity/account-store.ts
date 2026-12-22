import * as S from "effect/Schema";
import { script } from "../migrations.ts";
import { databaseFor, stmt } from "../sqlite.ts";

export { transaction } from "../sqlite.ts";

export const accountDb = databaseFor("account", {
  "001_initial": script(`
    CREATE TABLE IF NOT EXISTS agent_entries (
      key TEXT PRIMARY KEY,
      value TEXT,
      chat TEXT,
      position INTEGER,
      role TEXT,
      text TEXT,
      updated INTEGER
    );
    CREATE INDEX IF NOT EXISTS agent_entries_turns ON agent_entries (chat, position);
    CREATE INDEX IF NOT EXISTS agent_entries_updated ON agent_entries (updated);
    CREATE TABLE IF NOT EXISTS agent_unconfirmed (key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS agent_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, mutation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_outbox_groups (first_id INTEGER PRIMARY KEY, size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `),
});

type Saved = {
  user: string;
  copy: string;
  client: string;
  device: string;
  version: number;
  sent: number;
  /** The account that may import this device's agents, or true once they are imported. */
  "local-agents": string | true;
  "account-cleared": boolean;
  "session-ended": boolean;
  "swift-outbox": boolean;
};
const saved: { [Key in keyof Saved]: S.ConstraintDecoder<Saved[Key]> } = {
  user: S.String,
  copy: S.String,
  client: S.String,
  device: S.String,
  version: S.Finite,
  sent: S.Finite,
  "local-agents": S.Union([S.String, S.Literal(true)]),
  "account-cleared": S.Boolean,
  "session-ended": S.Boolean,
  "swift-outbox": S.Boolean,
};

export function savedAs<A>(key: string, schema: S.ConstraintDecoder<A>): A | null {
  const row = stmt(accountDb(), "SELECT value FROM agent_sync_state WHERE key = ?").get(key);
  return row ? S.decodeUnknownSync(schema)(JSON.parse(String(row.value))) : null;
}

export function save(key: string, value: S.Json): void {
  stmt(
    accountDb(),
    "INSERT INTO agent_sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
}

export const state = <Key extends keyof Saved>(key: Key) => savedAs(key, saved[key]);

export const setState = <Key extends keyof Saved>(key: Key, value: Saved[Key]) => save(key, value);

export function ownId(key: "copy" | "client" | "device"): string {
  let id = state(key);
  if (!id) {
    id = crypto.randomUUID();
    setState(key, id);
  }
  return id;
}
