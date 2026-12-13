import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { onShutdown, subscribe } from "./background.ts";
import { evaluate } from "./effects.ts";
import { ALL_MODULES, setModules, type CoreModule } from "./modules.ts";
import { claimPlatform, type Platform } from "./platform.ts";

export const Host = Context.Service<Platform>("otter/Host");

export function hostLayer(platform: Platform, modules: readonly CoreModule[] = ALL_MODULES) {
  return Layer.effect(
    Host,
    Effect.gen(function* () {
      yield* subscribe(() => claimPlatform(platform));
      yield* evaluate(() => setModules(modules));
      yield* onShutdown(() => platform.google.cancelSignIn?.());
      yield* onShutdown(() => platform.microsoft?.cancelSignIn?.());
      return platform;
    }),
  );
}
