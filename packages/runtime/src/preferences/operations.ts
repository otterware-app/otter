import * as S from "effect/Schema";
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
import { evaluate, type Operations } from "../effects.ts";
import { settingsPatch } from "@otter/contracts";
import { readSettings, changeSettings } from "./settings-store.ts";
import { checkPreferenceOwner } from "./session.ts";

const owned = <A>(owner: string | null | undefined, action: Effect.Effect<A, Error>) =>
  evaluate(() => checkPreferenceOwner(owner)).pipe(Effect.andThen(action));
const readSettingsPatch = S.decodeUnknownResult(settingsPatch, {
  onExcessProperty: "error",
  errors: "all",
});

export const settingsApi: Operations<SettingsOperations> = {
  get: () => readSettings,
  set: (params) =>
    Effect.gen(function* () {
      const patch = readSettingsPatch(params);
      if (patch._tag === "Failure") {
        const issue = patch.failure.issue;
        const first =
          issue._tag === "Composite"
            ? issue.issues.find((i) => i._tag === "Pointer" && i.issue._tag !== "UnexpectedKey")
            : undefined;
        const field = first?._tag === "Pointer" ? first.path[0] : undefined;
        return yield* Effect.fail(
          new Error(field ? `Invalid setting: ${String(field)}.` : "Invalid settings."),
        );
      }
      const values = Object.entries(patch.success).filter(([, value]) => value !== undefined);
      return yield* values.length ? changeSettings(Object.fromEntries(values)) : readSettings;
    }),
};

export const preferences: Operations<PreferenceOperations> = {
  getUi: (params) => Effect.flatMap(readUiPreferences(params?.initialize === true), uiSnapshot),
  setUi: (params) =>
    typeof params?.key === "string" && typeof params.value === "string"
      ? owned(params.owner, changeUiPreference(params.key, params.value, params.missing === true))
      : Effect.fail(new Error("key and value are required.")),
};

export const keybindings: Operations<KeybindingOperations> = {
  read: (params) => owned(params?.owner, readBindings),
  write: (params) => owned(params?.owner, changeKeybindings(params?.rules)),
};
