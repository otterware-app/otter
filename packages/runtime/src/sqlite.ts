import { backendCache } from "./cache.ts";
import { migrate, type Migrations } from "./migrations.ts";
import { platform, type SqlDatabase, type SqlStatement } from "./platform.ts";

// A host may reuse its bridge object after opening a different database.
export function databaseFor(owner: string, migrations: Migrations) {
  const ready = backendCache(() => new WeakSet<SqlDatabase>());
  return () => {
    const db = platform().database();
    const opened = ready();
    if (!opened.has(db)) {
      migrate(db, owner, migrations);
      opened.add(db);
    }
    return db;
  };
}

const prepared = backendCache(() => new WeakMap<SqlDatabase, Map<string, SqlStatement>>());
// Mail searches and alias filters can produce many different SQL statements.
const MAX_STATEMENTS = 200;

export function hasTable(name: string): boolean {
  return !!stmt(
    platform().database(),
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  ).get(name);
}

export function stmt(db: SqlDatabase, sql: string): SqlStatement {
  const databases = prepared();
  let statements = databases.get(db);
  if (!statements) {
    statements = new Map();
    databases.set(db, statements);
  }
  let statement = statements.get(sql);
  if (statement) statements.delete(sql);
  else {
    statement = db.prepare(sql);
    if (statements.size >= MAX_STATEMENTS) statements.delete(statements.keys().next().value!);
  }
  statements.set(sql, statement);
  return statement;
}

export function transaction<T>(db: SqlDatabase, work: () => T): T {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
