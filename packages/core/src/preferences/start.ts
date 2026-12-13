import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { onOtterAccountChange } from "../identity/otter-account.ts";
import { AccountChanged } from "../runtime/account-copy.ts";
import { subscribe, supervised } from "../runtime/background.ts";
import { broadcast } from "../runtime/events.ts";
import { settingsApi, preferences, keybindings } from "./operations.ts";
import { selectPreferences } from "./preferences.ts";
import { onSettingsChanged } from "./settings-store.ts";

const follow = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  const select = selectPreferences.pipe(
    Effect.catch((error) => (error instanceof AccountChanged ? Effect.void : Effect.fail(error))),
  );
  yield* subscribe(() => onSettingsChanged((settings) => broadcast("settings:changed", settings)));
  yield* subscribe(() => onOtterAccountChange(() => run(supervised("Preferences.select", select))));
});

export const openPreferences = Effect.gen(function* () {
  yield* selectPreferences;
  return { settings: settingsApi, preferences, keybindings, follow };
});
