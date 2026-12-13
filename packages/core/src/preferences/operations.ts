import {
  type KeybindingOperations,
  type PreferenceOperations,
  type SettingsOperations,
} from "@otter/contracts/operations";
import {
  readUiPreferences,
  uiSnapshot,
  readBindings,
  changeKeybindings,
  changeUiPreference,
} from "./preferences.ts";
import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "../runtime/effects.ts";
import { settingsPatch } from "@otter/contracts";
import { readSettings, changeSettings } from "./settings-store.ts";
import { checkPreferenceOwner } from "./session.ts";

const owned = <A>(owner: string | null | undefined, action: Effect.Effect<A, Error>) =>
  evaluate(() => checkPreferenceOwner(owner)).pipe(Effect.andThen(action));

export const settingsApi: Operations<SettingsOperations> = {
  get: () => readSettings,
  set: (params) =>
    Effect.gen(function* () {
      const patch = settingsPatch.safeParse(params);
      if (!patch.success) {
        const field = patch.error.issues[0]?.path[0];
        return yield* Effect.fail(
          new Error(field ? `Invalid setting: ${String(field)}.` : "Invalid settings."),
        );
      }
      const values = Object.entries(patch.data).filter(([, value]) => value !== undefined);
      return yield* values.length ? changeSettings(Object.fromEntries(values)) : readSettings;
    }),
};

export const preferences: Operations<PreferenceOperations> = {
  getUi: (params) => Effect.map(readUiPreferences(params?.initialize === true), uiSnapshot),
  setUi: (params) =>
    typeof params?.key === "string" && typeof params.value === "string"
      ? owned(params.owner, changeUiPreference(params.key, params.value, params.missing === true))
      : Effect.fail(new Error("key and value are required.")),
};

export const keybindings: Operations<KeybindingOperations> = {
  read: (params) => owned(params?.owner, readBindings),
  write: (params) => owned(params?.owner, changeKeybindings(params?.rules)),
};
