import { drizzle } from "drizzle-orm/d1";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import * as schema from "./schema.ts";
export const openDb = (db: D1Database) => drizzle(db, { schema, casing: "snake_case" });
export type Db = ReturnType<typeof openDb>;

class TransientD1Read extends Data.TaggedError("TransientD1Read")<{ cause: Error }> {}

function readFailure(error: Error): Error | TransientD1Read {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause)
    if (/^D1_ERROR: internal error\b/i.test(cause.message))
      return new TransientD1Read({ cause: error });
  return error;
}

/** Reads once more after a transient D1 failure. Only for reads: a write may have landed. */
export function retryingRead<T>(read: () => PromiseLike<T>) {
  return attempt(read).pipe(
    Effect.mapError(readFailure),
    Effect.catchTag("TransientD1Read", () => attempt(read)),
  );
}
