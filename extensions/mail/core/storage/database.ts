import { databaseFor, transaction } from "@otter/runtime/sqlite";
import { initial } from "./migrations/001-initial.ts";
import { schedule } from "./migrations/002-schedule.ts";
import { refreshThreads } from "./thread-index.ts";

export const getDb = databaseFor("mail", {
  "001_initial": initial,
  "002_schedule": schedule,
});

export function inTransaction(fn: () => void): void {
  const d = getDb();
  transaction(d, () => {
    fn();
    refreshThreads(d);
  });
}
