import * as Effect from "effect/Effect";
import { prefKey } from "@otter/contracts/agent-sync";
import { UI_PREFERENCE_FIELDS } from "@otter/contracts/operations";
import {
  canImportLocalPreferences,
  entries,
  entry,
  mutateEffect,
} from "../identity/account-sync.ts";
import { getOtterUser } from "../identity/otter-account.ts";

export const SETTING = "settings:";
export const KEYBINDINGS = "keybindings";

const uiKeys = new Set<string>(UI_PREFERENCE_FIELDS.keys);
export const isUiKey = (name: string) => uiKeys.has(name);

export function accountPreferences(prefix = "") {
  const start = prefKey(prefix);
  return new Map(entries<unknown>(start).map(({ key, value }) => [key.slice(start.length), value]));
}

/** Only an installation's first account may adopt choices without a known owner. */
export function canImportPreferences(): boolean {
  return !getOtterUser() || canImportLocalPreferences();
}

export const share = Effect.fnUntraced(function* (
  values: Record<string, unknown>,
  missing = false,
): Effect.fn.Return<boolean, Error> {
  if (!getOtterUser()) return false;
  const changed = Object.entries(values).filter(([name, value]) => {
    const saved = entry(prefKey(name));
    return missing ? saved === undefined : JSON.stringify(saved) !== JSON.stringify(value);
  });
  if (!changed.length) return false;
  yield* mutateEffect(
    changed.map(([name, value]) => ({
      op: "pref.set",
      name,
      value,
      ...(missing && { missing: true }),
    })),
  );
  return true;
});
