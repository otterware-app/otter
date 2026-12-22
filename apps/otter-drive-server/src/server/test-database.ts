import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

// Exercise the real auth library and all SQL migrations against SQLite.
export class Database {
  sqlite = new DatabaseSync(":memory:");
  constructor(beforeMigration?: (db: DatabaseSync, file: string) => void) {
    for (const file of readdirSync(new URL("../../migrations/", import.meta.url))
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      beforeMigration?.(this.sqlite, file);
      this.sqlite.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
    }
  }
  exec(sql: string) {
    this.sqlite.exec(sql);
  }
  prepare(sql: string, params: SQLInputValue[] = []) {
    const db = this.sqlite;
    const statement = {
      bind: (...values: SQLInputValue[]) => this.prepare(sql, values),
      async all() {
        const results = db.prepare(sql).all(...params);
        const meta = db
          .prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id")
          .get();
        return { results, success: true, meta };
      },
      async run() {
        return statement.all();
      },
      async first() {
        return db.prepare(sql).get(...params) ?? null;
      },
      /** For batch: run now, so nothing else runs inside its transaction. */
      runNow() {
        const results = db.prepare(sql).all(...params);
        const meta = db
          .prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id")
          .get();
        return { results, success: true, meta };
      },
    };
    return statement;
  }
  // All at once, as D1 runs a batch: awaiting between statements would let
  // another batch begin inside this one's transaction.
  async batch(statements: ReturnType<Database["prepare"]>[]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.runNow());
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}
