import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema.ts";
import * as D1 from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import { isSqlError } from "effect/sql/SqlError";
import { isSchemaError } from "effect/Schema";
import type { Env } from "./env.ts";

export function runDb<A, E>(env: Env, work: Effect.Effect<A, E, D1.D1Client>) {
  return Effect.runPromise(
    work.pipe(Effect.provide(D1.layer({ db: env.DB })), Effect.mapError(databaseCause)),
  );
}
function databaseCause<E>(error: E) {
  if (isSchemaError(error)) return new Error("Invalid stored data");
  return isSqlError(error) && error.reason.cause instanceof Error ? error.reason.cause : error;
}

export const openDb = (env: Env, client?: typeof D1.D1Client.Service) => ({
  adapter: drizzle(env.DB, { schema, casing: "snake_case" }),
  run<A, E>(work: Effect.Effect<A, E, D1.D1Client>) {
    // The cached session adapter never captures a request's SQL client.
    if (!client) return runDb(env, work);
    return Effect.runPromise(
      work.pipe(Effect.provideService(D1.D1Client, client), Effect.mapError(databaseCause)),
    );
  },
});
export type Db = ReturnType<typeof openDb>;
