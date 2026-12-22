import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import { active, type AgentTab } from "./session.ts";

export function settle(page: AgentTab, navigation?: Promise<void>) {
  const { contents, stopped } = page;
  const loaded = Effect.gen(function* () {
    yield* active(page);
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
  return Effect.raceFirst(loaded, Deferred.await(stopped));
}
