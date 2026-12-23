import { BackendScope } from "./background.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import { ALL_MODULES, setModules, type CoreModule } from "./modules.ts";
import type { Platform } from "./platform.ts";
import { hostServices } from "./services.ts";
import { RuntimeResources, makeResources } from "./scope.ts";

export function hostLayer(host: Platform, modules: readonly CoreModule[] = ALL_MODULES) {
  const transport = host.request
    ? FetchHttpClient.layer.pipe(
        Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, host.request)),
      )
    : FetchHttpClient.layer;
  const dependencies = Layer.mergeAll(
    Layer.succeedContext(hostServices(host)),
    transport,
    Layer.effect(BackendScope, Effect.scope),
  );
  const resources = Layer.effect(RuntimeResources, makeResources).pipe(
    Layer.provideMerge(dependencies),
  );
  return Layer.effectDiscard(
    Effect.gen(function* () {
      setModules(modules);
      yield* Effect.addFinalizer(() => Effect.sync(() => host.google?.cancelSignIn?.()));
      yield* Effect.addFinalizer(() => Effect.sync(() => host.microsoft?.cancelSignIn?.()));
    }),
  ).pipe(Layer.provideMerge(resources));
}

export type HostLayer = ReturnType<typeof hostLayer>;
