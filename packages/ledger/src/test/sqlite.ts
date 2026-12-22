import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { SqlClient } from "effect/sql/SqlClient";
import { makeSqlClient } from "../../../runtime/src/sql-client.ts";
import { openLedger } from "../ledger.ts";
import { migrate } from "../sql.ts";
import type { LedgerOptions } from "../store.ts";

export function memorySql() {
  const db = new DatabaseSync(":memory:");
  return makeSqlClient({
    exec: (query) => db.exec(query),
    prepare(query) {
      const statement = db.prepare(query);
      return {
        get: (...params) => statement.get(...params),
        run: (...params) => statement.run(...params),
        all(...params) {
          if (params.length > 100) throw new Error("A Durable Object binds at most 100 values.");
          return statement.all(...params);
        },
      };
    },
  });
}
export function memoryLedger(sql = memorySql(), options?: LedgerOptions) {
  const provide = Effect.provideService(SqlClient, sql);
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient>) => Effect.runSync(provide(effect));
  run(migrate);
  return { ...openLedger(options), run, provide };
}
