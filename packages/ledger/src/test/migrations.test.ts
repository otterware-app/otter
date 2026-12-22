import * as Effect from "effect/Effect";
import { SqlClient } from "effect/sql/SqlClient";
import { isSqlError } from "effect/sql/SqlError";
import { expect, it } from "vite-plus/test";
import { meta, migrate } from "../sql.ts";
import { memorySql } from "./sqlite.ts";

it("keeps the previous ledger version when recording the next one fails", () => {
  const sql = memorySql();
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient>) =>
    Effect.runSync(Effect.provideService(effect, SqlClient, sql));
  run(sql`CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  run(sql`CREATE TRIGGER stop_upgrade BEFORE UPDATE ON ledger_meta WHEN NEW.value = '2'
         BEGIN SELECT RAISE(ABORT, 'Upgrade stopped'); END`);
  expect(isSqlError(run(Effect.flip(migrate)))).toBe(true);
  expect(run(meta("schema"))).toBe("1");
  run(sql`DROP TRIGGER stop_upgrade`);
  run(migrate);
  expect(run(meta("schema"))).toBe("8");
  run(migrate);
  expect(run(meta("schema"))).toBe("8");
});
