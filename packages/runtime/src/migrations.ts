import * as Effect from "effect/Effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Semaphore from "effect/Semaphore";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";

import type { SqlDatabase, SqlValue } from "./platform.ts";

/** Keyed `001_what_it_does`. One that shipped never changes: add the next number instead. */
export type Migrations = Record<string, Effect.Effect<void, SqlError, SqlClient.SqlClient>>;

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

function connect(db: SqlDatabase): Connection {
  const rows = (sql: string, params: readonly unknown[]) =>
    attempt(() => db.prepare(sql).all(...(params as readonly SqlValue[])));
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

const client = (db: SqlDatabase) =>
  SqlClient.make({
    ...SqlClient.makeSqliteAcquirers({
      connection: Effect.succeed(connect(db)),
      semaphore: Semaphore.makeUnsafe(1),
    }),
    compiler: Statement.makeCompilerSqlite(),
    driver: "platform",
    spanAttributes: [],
    // A table's first use can come inside another store's transaction, where BEGIN is refused.
    beginTransaction: "SAVEPOINT migrations",
    commit: "RELEASE migrations",
    rollback: "ROLLBACK TO migrations; RELEASE migrations",
  });

/** Runs SQL holding any number of statements. */
export const script = (statements: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => Effect.asVoid(sql.unsafe(statements).unprepared));

/** Runs the migrations `owner`'s tables haven't had, all or none. */
export function migrate(db: SqlDatabase, owner: string, migrations: Migrations): void {
  Effect.runSync(
    Migrator.make({})({
      loader: Migrator.fromRecord(migrations),
      table: `${owner}_migrations`,
    }).pipe(
      Effect.provideServiceEffect(SqlClient.SqlClient, client(db)),
      Effect.provide(Reactivity.layer),
      Effect.mapError((error) =>
        error._tag === "MigrationError" && error.cause instanceof Error ? error.cause : error,
      ),
    ),
  );
}
