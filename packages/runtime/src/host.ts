import { effectReports, relayTraceHeaders } from "@otter/shared/effect-reports";
import { BackendScope } from "./background.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import { RelayTraceHeaders } from "./identity/relay-transport.ts";
import { reportsEnabled } from "./preferences/settings-store.ts";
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
    host.errorReports
      ? Layer.merge(
          effectReports,
          Layer.succeed(RelayTraceHeaders, () =>
            reportsEnabled() ? relayTraceHeaders() : undefined,
          ),
        )
      : Layer.empty,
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
