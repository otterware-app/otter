import * as Effect from "effect/Effect";
import { databaseOf } from "@otter/runtime/sql-client";
import { initial } from "./migrations/001-initial.ts";
import { schedule } from "./migrations/002-schedule.ts";
import { refreshThreads } from "./thread-index.ts";

export const getDb = databaseOf("mail", {
  "001_initial": initial,
  "002_schedule": schedule,
});

export const atomic = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.flatMap(getDb, (sql) => sql.withTransaction(work));

export const updatingThreads = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  atomic(Effect.tap(work, () => Effect.flatMap(getDb, refreshThreads)));
