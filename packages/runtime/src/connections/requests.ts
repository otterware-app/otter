import * as Predicate from "effect/Predicate";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";

export type Lane = "sync" | "backfill" | "prefetch";

/** The background work a request is part of. Unset, someone is waiting for it. */
export const CurrentLane = Context.Reference<Lane | undefined>("otter/CurrentLane", {
  defaultValue: () => undefined,
});

/** A message the user opened goes first. Record the steps for the log of a slow read. */
export type Opened = {
  mark(step: "queued" | "signedIn" | "answered" | "read"): void;
};

export const isSyncCancelled = (error: unknown): error is SyncCancelled =>
  Predicate.isTagged(error, "SyncCancelled");

export class SyncCancelled extends Data.TaggedError("SyncCancelled")<{ message: string }> {
  constructor(accountId: string) {
    super({ message: `sync cancelled: ${accountId} was removed` });
  }
}

const rank = { opened: 0, user: 1, sync: 2, backfill: 3, prefetch: 4 };

export function requestSlots(capacity: number, reserved = 0) {
  let busy = 0;
  const waiting = Object.keys(rank).map(() => new Set<Deferred.Deferred<void, SyncCancelled>>());
  const limit = (priority: number) => (priority <= rank.user ? capacity : capacity - reserved);
  function release() {
    busy--;
    for (const [priority, lane] of waiting.entries()) {
      if (busy >= limit(priority)) break;
      const next = lane.values().next().value;
      if (!next) continue;
      lane.delete(next);
      busy++;
      Deferred.doneUnsafe(next, Effect.void);
      break;
    }
  }
  return {
    get busy() {
      return busy > 0;
    },
    take: (opened: Opened | undefined, lane: Lane | undefined, giveBack = release) =>
      Effect.suspend(() => {
        const priority = rank[opened ? "opened" : (lane ?? "user")];
        if (busy < limit(priority)) {
          busy++;
          return Effect.void;
        }
        const queue = waiting[priority]!;
        const turn = Deferred.makeUnsafe<void, SyncCancelled>();
        queue.add(turn);
        return Deferred.await(turn).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              if (!queue.delete(turn)) giveBack();
            }),
          ),
        );
      }),
    release,
    cancel(accountId: string) {
      for (const lane of waiting) {
        for (const turn of lane)
          Deferred.doneUnsafe(turn, Effect.fail(new SyncCancelled(accountId)));
        lane.clear();
      }
    },
  };
}
