import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import { subscribe, supervised } from "@otter/runtime/background";
import { attempt } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { openImap } from "./connection.ts";
import { isSignInFailure } from "@otter/runtime/connections/protocol-errors";

// Renew IDLE before servers disconnect at 30 minutes.
const RENEW_MS = 25 * 60_000;
const DEBOUNCE_MS = 1_000;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
const IDLE_GAP_MS = 30_000;
const HEALTHY_MS = 60_000;

const watch = Effect.fn("IMAP.watch")(function* (accountId: string, onChange: () => void) {
  const wakes = yield* Queue.dropping<void>(1);
  yield* subscribe(() =>
    platform().onResume(() => {
      Queue.offerUnsafe(wakes, undefined);
    }),
  );
  const schedule = yield* FiberHandle.makeRuntime<never>();
  const changed = () => schedule(Effect.delay(Effect.sync(onChange), DEBOUNCE_MS));
  const resumed = (ms: number) =>
    Queue.take(wakes).pipe(Effect.timeoutOption(ms), Effect.map(Option.isSome));

  let failures = 0;
  const connected = Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      attempt((signal) => openImap(accountId, signal)),
      (open) => Effect.sync(() => open.close()),
      { interruptible: true },
    );
    if (!client.has("IDLE")) {
      logger.info("imap-watch", "The server cannot IDLE. Syncing on the timer.");
      yield* attempt(() => client.logout());
      return;
    }
    yield* attempt(() => client.select("INBOX"));
    changed();
    for (;;) {
      const start = Date.now();
      const session = yield* attempt(() => client.idle(changed));
      const ended = attempt(() => session.done).pipe(Effect.as("ended" as const));
      const wake = resumed(RENEW_MS).pipe(Effect.map((woke) => (woke ? "wake" : "renew")));
      const reason = yield* Effect.raceFirst(ended, wake);
      if (reason !== "ended") yield* attempt(() => session.stop());
      const elapsed = Date.now() - start;
      if (elapsed >= HEALTHY_MS) failures = 0;
      if (reason === "wake" || (elapsed < IDLE_GAP_MS && (yield* resumed(IDLE_GAP_MS - elapsed))))
        changed();
    }
  }).pipe(Effect.scoped);

  for (;;) {
    const outcome = yield* Effect.result(connected);
    if (outcome._tag === "Success") return;
    if (isSignInFailure(outcome.failure)) {
      // The refused credential has been set aside. A reconnect loop would keep trying it.
      onChange();
      return;
    }
    const delay = Math.min(RETRY_MIN_MS * 2 ** failures++, RETRY_MAX_MS);
    logger.info("imap-watch", "IDLE disconnected", { delay, reason: outcome.failure.message });
    yield* resumed(delay);
  }
});

export function watchInbox(accountId: string, onChange: () => void) {
  const job = Effect.runFork(Effect.scoped(supervised("IMAP.watch", watch(accountId, onChange))));
  return () => Effect.runPromise(Fiber.interrupt(job));
}
