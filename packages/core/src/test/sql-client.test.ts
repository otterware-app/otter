import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";

import type { SqlDatabase } from "@otter/runtime/platform";
import { makeSqlClient, undisturbed } from "@otter/runtime/sql-client";

function counter() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE counter (n INTEGER); INSERT INTO counter VALUES (0);");
  const sql = makeSqlClient(db as unknown as SqlDatabase);
  const read = Effect.map(sql<{ n: number }>`SELECT n FROM counter`, ([row]) => row!.n);
  /** More steps than a fiber runs before it lets others in. */
  const slowly = Effect.forEach(Array.from({ length: 3_000 }), () => Effect.void, {
    discard: true,
  });
  const increment = Effect.gen(function* () {
    const n = yield* read;
    yield* slowly;
    yield* sql`UPDATE counter SET n = ${n + 1}`;
  });
  return { sql, read, increment };
}
const together = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.all(
    Array.from({ length: 20 }, () => work),
    { concurrency: "unbounded", discard: true },
  );

it("loses writes to work in between, without a transaction", async () => {
  const { read, increment } = counter();
  await Effect.runPromise(together(increment));
  expect(await Effect.runPromise(read)).toBeLessThan(20);
});

it("keeps what a transaction read true until it writes", async () => {
  const { sql, read, increment } = counter();
  await Effect.runPromise(together(sql.withTransaction(increment)));
  expect(await Effect.runPromise(read)).toBe(20);
});

it("keeps what undisturbed work read true until it writes", async () => {
  const { read, increment } = counter();
  await Effect.runPromise(together(undisturbed(increment)));
  expect(await Effect.runPromise(read)).toBe(20);
});

it("answers at once, outside an Effect, whatever else is using the database", async () => {
  const { read } = counter();
  let busy = true;
  const others = Effect.runPromise(together(Effect.repeat(read, { times: 500 }))).then(() => {
    busy = false;
  });
  while (busy) {
    expect(Effect.runSync(read)).toBe(0);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await others;
});

it("undoes a failed or interrupted transaction, and only its own part inside another", async () => {
  const { sql, read, increment } = counter();
  const failing = sql.withTransaction(Effect.andThen(increment, Effect.fail("no")));
  expect(Exit.isFailure(await Effect.runPromiseExit(failing))).toBe(true);
  const stopped = sql.withTransaction(Effect.andThen(increment, Effect.interrupt));
  expect(Exit.isFailure(await Effect.runPromiseExit(stopped))).toBe(true);
  expect(await Effect.runPromise(read)).toBe(0);
  await Effect.runPromise(sql.withTransaction(Effect.andThen(increment, Effect.ignore(failing))));
  expect(await Effect.runPromise(read)).toBe(1);
});

it("gives the database's own reason for a refused statement", async () => {
  const { sql } = counter();
  const error = await Effect.runPromise(Effect.flip(sql`SELECT missing FROM counter`));
  expect(error.reason.message).toContain("no such column: missing");
});
