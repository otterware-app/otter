import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as RcRef from "effect/RcRef";
import * as Scope from "effect/Scope";
import { providerFailure } from "@otter/core/extension-kit";
import { agentWorkspace } from "@otter/otter-desktop/extension-kit";
import { CodexAppServer } from "./codex-app-server.ts";
import type { CodexSettings } from "./settings.ts";

export const serverFor = (settings: CodexSettings) =>
  agentWorkspace.pipe(
    Effect.mapError(providerFailure),
    Effect.flatMap((cwd) => CodexAppServer.start(settings, cwd)),
  );

// Calls for skills and history can overlap. Only the last release starts the idle timeout.
export function utilityServer() {
  const scope = Scope.makeUnsafe();
  let current: RcRef.RcRef<CodexAppServer, Error> | undefined;
  const use = Effect.fnUntraced(function* <T>(
    settings: CodexSettings,
    fn: (server: CodexAppServer) => Effect.Effect<T, Error>,
  ) {
    if (scope.state._tag === "Closed") return yield* Effect.fail(new Error("Codex stopped."));
    const ref = (current ??= yield* Scope.provide(
      RcRef.make({ acquire: serverFor(settings), idleTimeToLive: 60_000 }),
      scope,
    ));
    return yield* Effect.scoped(
      Effect.gen(function* () {
        let server = yield* RcRef.get(ref);
        if (!server.alive) {
          yield* RcRef.invalidate(ref);
          server = yield* RcRef.get(ref);
        }
        return yield* fn(server);
      }),
    );
  });
  return {
    use,
    stop() {
      Effect.runFork(Scope.close(scope, Exit.void));
    },
  };
}
