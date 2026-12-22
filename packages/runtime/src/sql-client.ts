import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import { PreventSchedulerYield } from "effect/Scheduler";
import * as Semaphore from "effect/Semaphore";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";

import { backendCache } from "./cache.ts";
import { platform, type SqlDatabase, type SqlStatement, type SqlValue } from "./platform.ts";

const attempt = <A>(work: () => A) =>
  Effect.try({
    try: work,
    catch: (cause) =>
      new SqlError({
        reason: classifySqliteError(cause, {
          message: cause instanceof Error ? cause.message : String(cause),
        }),
      }),
  });

// Mail searches and alias filters can produce many different SQL statements.
const MAX_STATEMENTS = 200;

function connect(db: SqlDatabase): Connection {
  const kept = new Map<string, SqlStatement>();
  const prepared = (sql: string) => {
    let statement = kept.get(sql);
    if (statement) kept.delete(sql);
    else {
      statement = db.prepare(sql);
      if (kept.size >= MAX_STATEMENTS) kept.delete(kept.keys().next().value!);
    }
    kept.set(sql, statement);
    return statement;
  };
  const rows = (sql: string, params: readonly unknown[]) =>
    attempt(() => prepared(sql).all(...(params as readonly SqlValue[])));
  const values = (sql: string, params: readonly unknown[]) =>
    Effect.map(rows(sql, params), (all) => all.map((row) => Object.values(row)));
  return {
    execute: rows,
    executeRaw: rows,
    executeValues: values,
    executeValuesUnprepared: values,
    executeStream: (sql, params) => Stream.fromIterableEffect(rows(sql, params)),
    // `prepare` reads one statement and ignores the rest; `exec` runs them all.
    executeUnprepared: (sql) => attempt(() => (db.exec(sql), [])),
  };
}

/**
 * Runs `work` without letting other work in between its steps, as long as none waits on anything
 * but the database: what it read or checked still holds when it writes.
 */
export const undisturbed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.provideService(work, PreventSchedulerYield, true);

/**
 * Effect SQL over the app's SQLite. A transaction is `undisturbed`. Never wait on anything but the database inside one:
 * everything else that needs the database would wait too.
 */
export const makeSqlClient = (db: SqlDatabase): SqlClient.SqlClient => {
  const acquirers = SqlClient.makeSqliteAcquirers({
    connection: Effect.succeed(connect(db)),
    semaphore: Semaphore.makeUnsafe(1),
  });
  return Effect.runSync(
    SqlClient.make({
      ...acquirers,
      // Paused halfway, a statement would keep the database from everyone else.
      borrower: (statement) => undisturbed(acquirers.borrower(statement)),
      compiler: Statement.makeCompilerSqlite(),
      driver: "platform",
      spanAttributes: [],
      releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
    }).pipe(
      Effect.map((client) => ({ client, withTransaction: client.withTransaction })),
      Effect.map(({ client, withTransaction }) =>
        Object.assign(client, {
          withTransaction: <R, E, A>(work: Effect.Effect<A, E, R>) =>
            undisturbed(withTransaction(work)).pipe(Effect.withTracerEnabled(false)),
        }),
      ),
      Effect.provide(Reactivity.layer),
    ),
  );
};

/** Keyed `001_what_it_does`. One that shipped never changes: add the next number instead. */
export type Migrations = Record<string, Effect.Effect<void, SqlError, SqlClient.SqlClient>>;

/** Runs SQL holding any number of statements. */
export const script = (statements: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => Effect.asVoid(sql.unsafe(statements).unprepared));

/** Runs the migrations `owner`'s tables haven't had, all or none. */
export const migrate = (sql: SqlClient.SqlClient, owner: string, migrations: Migrations) =>
  Migrator.make({})({
    loader: Migrator.fromRecord(migrations),
    table: `${owner}_migrations`,
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.catchTag("MigrationError", (error) =>
      error.cause instanceof SqlError ? Effect.fail(error.cause) : Effect.die(error),
    ),
  );

const clients = backendCache(() => new WeakMap<SqlDatabase, SqlClient.SqlClient>());
const sharedClient = Effect.sync(() => {
  const db = platform().database();
  let sql = clients().get(db);
  if (!sql) clients().set(db, (sql = makeSqlClient(db)));
  return sql;
});

/** The database, once `owner`'s tables are there. Every owner shares one client. */
export function databaseOf(owner: string, migrations: Migrations) {
  const ready = backendCache(() => new WeakSet<SqlClient.SqlClient>());
  return Effect.gen(function* () {
    const sql = yield* sharedClient;
    if (!ready().has(sql)) {
      yield* migrate(sql, owner, migrations);
      ready().add(sql);
    }
    return sql;
  });
}

/** Whether a feature's tables are here yet, without making them. */
export const hasTable = Effect.fnUntraced(function* (name: string) {
  const sql = yield* sharedClient;
  const found = yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ${name}`;
  return found.length > 0;
});
