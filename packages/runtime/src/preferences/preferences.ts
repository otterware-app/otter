import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { prefKey } from "@otter/contracts/agent-sync";
import { OLD_THEME_KEYS, previousTheme, UI_PREFERENCE_FIELDS } from "@otter/contracts/operations";
import { entry, syncAccountData } from "../identity/account-sync.ts";
import { backendCache } from "../cache.ts";
import { attempt, evaluate } from "../effects.ts";
import { broadcast } from "../events.ts";
import { localState } from "../local-state.ts";
import { logger } from "../logger.ts";
import { followUiPreferences } from "../modules.ts";
import { platform } from "../platform.ts";
import {
  accountPreferences,
  canImportPreferences,
  isUiKey,
  KEYBINDINGS,
  share,
} from "./account.ts";
import {
  cleanKeybindings,
  readKeybindings,
  writeKeybindings,
  type KeybindingsFile,
} from "./keybindings-store.ts";
import { preferenceOwner, preferenceSession } from "./session.ts";
import { followSettings, readSettings, syncedSettings } from "./settings-store.ts";

export type UiPreferences = Record<string, string>;

const runtime = backendCache(() => ({
  uiListeners: new Set<(ui: UiPreferences) => void>(),
  uiWrites: Semaphore.makeUnsafe(1),
  bindings: Semaphore.makeUnsafe(1),
  following: Semaphore.makeUnsafe(1),
  ui: undefined as UiPreferences | undefined,
  keys: undefined as KeybindingsFile | undefined,
}));

// The JSON files are the standalone desktop's choices and the initial import from an
// installed app. Once signed in, the account copy already persists edits and its outbox.
const uiFile = localState<UiPreferences>("ui-preferences.json", (stored) => {
  const ui = { ...stored };
  const theme = previousTheme((name) => ui[name]);
  if (theme) ui["otter:theme"] ??= theme;
  for (const key of OLD_THEME_KEYS) delete ui[key];
  return ui;
});
const deviceUi = Effect.map(uiFile.read, (stored) =>
  Object.fromEntries(
    Object.entries(stored).filter(([key, value]) => isUiKey(key) && typeof value === "string"),
  ),
);

// Save the account's own pick before importing device choices or changing the appearance.
const migrateAccountTheme = Effect.gen(function* () {
  if (entry(prefKey("otter:theme")) !== undefined) return;
  const theme = previousTheme((name) => entry(prefKey(name)));
  if (theme) yield* attempt(() => share({ "otter:theme": theme }, true));
});

const readUi = Effect.gen(function* () {
  const session = preferenceSession();
  const ui: UiPreferences = canImportPreferences() ? yield* deviceUi : {};
  yield* evaluate(session.assertActive);
  if (session.user) {
    const saved = accountPreferences();
    const theme = previousTheme((name) => saved.get(name));
    if (theme) ui["otter:theme"] = theme;
    for (const [name, value] of saved)
      if (isUiKey(name) && typeof value === "string") ui[name] = value;
  }
  return ui;
});

export function readUiPreferences(initialize = false): Effect.Effect<UiPreferences, Error> {
  return Effect.gen(function* () {
    const session = preferenceSession();
    const cached = yield* readUi;
    if (
      initialize &&
      platform().relaySession === "cookie" &&
      session.user &&
      Object.keys(cached).length === 0
    ) {
      yield* attempt(syncAccountData);
      yield* evaluate(session.assertActive);
      yield* followPreferences;
      yield* evaluate(session.assertActive);
      return yield* readUi;
    }
    return cached;
  });
}

export const getUiPreferences = (initialize = false) =>
  Effect.runPromise(readUiPreferences(initialize));

export function uiSnapshot(ui: UiPreferences): UiPreferences {
  const owner = preferenceOwner();
  return {
    ...ui,
    ...(owner && { [UI_PREFERENCE_FIELDS.owner]: owner }),
    ...(!canImportPreferences() && { [UI_PREFERENCE_FIELDS.canImport]: "false" }),
  };
}

export function onUiPreferencesChanged(listener: (ui: UiPreferences) => void): () => void {
  const { uiListeners } = runtime();
  uiListeners.add(listener);
  return () => uiListeners.delete(listener);
}

function applyUiPreferences(ui: UiPreferences): void {
  runtime().ui = ui;
  followUiPreferences(ui);
  for (const listener of runtime().uiListeners) listener(ui);
}

function publishUiPreferences(ui: UiPreferences): void {
  const snapshot = uiSnapshot(ui);
  applyUiPreferences(ui);
  broadcast("preferences:uiChanged", snapshot);
}

export function changeUiPreference(key: string, value: string, missing = false) {
  const session = preferenceSession();
  if (!isUiKey(key)) return Effect.fail(new Error("Invalid UI preference."));
  return Semaphore.withPermit(
    runtime().uiWrites,
    Effect.gen(function* () {
      yield* evaluate(session.assertActive);
      if (missing && !canImportPreferences()) return;
      if (session.user) {
        if (key === "otter:theme-source" || (missing && key === "otter:theme")) {
          yield* migrateAccountTheme;
          yield* evaluate(session.assertActive);
        }
        const changed = yield* attempt(() => share({ [key]: value }, missing));
        if (!changed) return;
      } else {
        const changed = yield* uiFile.modify((current) => {
          if (current[key] === value || (missing && current[key] !== undefined))
            return [false, current];
          return [true, { ...current, [key]: value }];
        }, session.assertActive);
        if (!changed) return;
      }
      yield* evaluate(session.assertActive);
      publishUiPreferences(yield* readUi);
    }).pipe(Effect.uninterruptible),
  );
}

export const setUiPreference = (key: string, value: string) =>
  Effect.runPromise(changeUiPreference(key, value));

function accountBindings(): KeybindingsFile | undefined {
  const saved = entry(prefKey(KEYBINDINGS));
  return Array.isArray(saved) ? { rules: cleanKeybindings(saved) } : undefined;
}

export const readBindings = Effect.suspend(() => {
  const session = preferenceSession();
  return Semaphore.withPermit(
    runtime().bindings,
    Effect.gen(function* () {
      yield* evaluate(session.assertActive);
      const saved = session.user && accountBindings();
      if (saved) return saved;
      if (!canImportPreferences()) return { rules: null };
      const result = yield* attempt(readKeybindings);
      yield* evaluate(session.assertActive);
      return session.user ? (accountBindings() ?? result) : result;
    }),
  );
});

export const changeKeybindings = Effect.fn("Preferences.changeKeybindings")(function* (
  rules: unknown,
) {
  const session = preferenceSession();
  return yield* Semaphore.withPermit(
    runtime().bindings,
    Effect.gen(function* () {
      yield* evaluate(session.assertActive);
      let result: KeybindingsFile;
      if (session.user) {
        result = { rules: yield* evaluate(() => cleanKeybindings(rules)) };
        yield* attempt(() => share({ [KEYBINDINGS]: result.rules }));
      } else {
        result = yield* attempt(() => writeKeybindings(rules, session.assertActive));
      }
      yield* evaluate(session.assertActive);
      runtime().keys = result;
      broadcast("keybindings:updated");
      return result;
    }).pipe(Effect.uninterruptible),
  );
});

export const selectPreferences = Effect.gen(function* () {
  const session = preferenceSession();
  const state = runtime();
  const ui = yield* readUi;
  yield* evaluate(session.assertActive);
  if (!state.ui) applyUiPreferences(ui);
  else if (JSON.stringify(state.ui) !== JSON.stringify(ui)) publishUiPreferences(ui);
  const patch = yield* followSettings;
  yield* evaluate(session.assertActive);
  if (patch && ("autoTranslate" in patch || "readLanguages" in patch))
    broadcast("translation:settingsChanged");
  const bindings = yield* readBindings;
  yield* evaluate(session.assertActive);
  if (state.keys && JSON.stringify(state.keys) !== JSON.stringify(bindings))
    broadcast("keybindings:updated");
  state.keys = bindings;
});

export const followPreferences = Effect.suspend(() => {
  const session = preferenceSession();
  if (!session.user) return Effect.void;
  const follow = Effect.gen(function* () {
    yield* evaluate(session.assertActive);
    yield* migrateAccountTheme;
    yield* evaluate(session.assertActive);
    if (canImportPreferences()) {
      const settings = yield* readSettings;
      yield* evaluate(session.assertActive);
      const { rules } = yield* readBindings;
      yield* evaluate(session.assertActive);
      const initial: Record<string, unknown> = {
        ...(yield* deviceUi),
        ...syncedSettings(settings),
      };
      yield* evaluate(session.assertActive);
      if (rules) initial[KEYBINDINGS] = rules;
      yield* attempt(() => share(initial, true));
    }
    if (session.current()) yield* selectPreferences;
  });
  return Semaphore.withPermit(runtime().following, follow).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (session.current())
          logger.failure("preferences", "Couldn't follow the account's preferences", err);
      }),
    ),
  );
});
