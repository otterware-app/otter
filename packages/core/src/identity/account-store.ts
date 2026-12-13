import { platform, type SqlDatabase } from "../runtime/platform.ts";

const opened = new WeakSet<SqlDatabase>();

export function accountDb(): SqlDatabase {
  const db = platform().database();
  if (opened.has(db)) return db;
  db.exec(`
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
    CREATE TABLE IF NOT EXISTS agent_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, mutation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_outbox_groups (first_id INTEGER PRIMARY KEY, size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  opened.add(db);
  return db;
}

export function transaction<T>(db: SqlDatabase, work: () => T): T {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function state<T>(key: string): T | null {
  const row = accountDb().prepare("SELECT value FROM agent_sync_state WHERE key = ?").get(key);
  return row ? (JSON.parse(String(row.value)) as T) : null;
}

export function setState(key: string, value: unknown): void {
  accountDb()
    .prepare(
      "INSERT INTO agent_sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(key, JSON.stringify(value));
}

export function ownId(key: string): string {
  let id = state<string>(key);
  if (!id) {
    id = crypto.randomUUID();
    setState(key, id);
  }
  return id;
}
