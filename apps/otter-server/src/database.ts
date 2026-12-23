import * as D1 from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import { runRelay } from "./error-reports.ts";
import { isSqlError } from "effect/sql/SqlError";
import { isSchemaError } from "effect/Schema";
import type { Env } from "./env.ts";

export function runDb<A, E>(
  env: Env,
  work: Effect.Effect<A, E, D1.D1Client>,
  options?: { signal: AbortSignal },
) {
  return runRelay(
    work.pipe(Effect.provide(D1.layer({ db: env.DB })), Effect.mapError(databaseCause)),
    options,
  );
}
export function databaseCause<E>(error: E) {
  if (isSchemaError(error)) return new Error("Invalid stored data");
  return isSqlError(error) && error.reason.cause instanceof Error ? error.reason.cause : error;
}
