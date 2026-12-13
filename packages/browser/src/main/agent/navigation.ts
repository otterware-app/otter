import * as Effect from "effect/Effect";

import type { AgentTab } from "./session.ts";

export function settle({ contents, signal }: AgentTab, navigation?: Promise<void>): Promise<void> {
  signal.throwIfAborted();
  const loaded = Effect.gen(function* () {
    if (navigation) {
      yield* Effect.promise(() => navigation).pipe(
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () => Effect.fail(new Error("Timed out loading this page.")),
        }),
      );
    }
    yield* Effect.sleep(400);
    if (!contents.isLoading()) return;
    yield* Effect.callback<void>((resume) => {
      const done = () => resume(Effect.void);
      contents.once("did-stop-loading", done);
      return Effect.sync(() => contents.off("did-stop-loading", done));
    }).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.void }));
  });
  const stopped = Effect.callback<never, Error>((resume) => {
    const stop = () =>
      resume(
        Effect.fail(signal.reason instanceof Error ? signal.reason : new Error("The tab closed.")),
      );
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
  return Effect.runPromise(Effect.raceFirst(loaded, stopped));
}
