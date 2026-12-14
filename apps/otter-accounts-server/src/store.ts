import { drizzle } from "drizzle-orm/d1";
import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import * as schema from "./schema.ts";
export const openDb = (db: D1Database) => drizzle(db, { schema, casing: "snake_case" });
export type Db = ReturnType<typeof openDb>;

function transient(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause)
    if (/^D1_ERROR: internal error\b/i.test(cause.message)) return true;
  return false;
}

/** Reads once more after a transient D1 failure. Only for reads: a write may have landed. */
export function retryingRead<T>(read: () => PromiseLike<T>): Promise<T> {
  return Effect.runPromise(attempt(read).pipe(Effect.retry({ times: 1, while: transient })));
}
