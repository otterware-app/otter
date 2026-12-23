import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { DEFAULT_SETTINGS, type AppSettings } from "@otter/contracts";
import { getOtterUser } from "../identity/otter-account.ts";
import { backendState } from "../scope.ts";
import { evaluate } from "../effects.ts";
import { localState } from "../local-state.ts";
import { accountPreferences, canImportPreferences, SETTING, share } from "./account.ts";
import { preferenceSession } from "./session.ts";

export {
  DEFAULT_SETTINGS,
  type AgentNotificationsMode,
  type AppSettings,
  type NotificationsMode,
} from "@otter/contracts";

const SYNCED_SETTINGS = [
  "syncIntervalSeconds",
  "notificationsMode",
  "agentNotificationsMode",
  "calendarReminders",
  "readLanguages",
  "autoTranslate",
  // An unanswered prompt on this device mustn't clear another device's answer.
  "usageAnalytics",
] as const satisfies readonly (keyof AppSettings)[];

const isSyncedSetting = (key: string) => (SYNCED_SETTINGS as readonly string[]).includes(key);

const settingsFile = localState<AppSettings>("settings.json", (stored) => ({
  ...DEFAULT_SETTINGS,
  ...stored,
}));

type SettingsListener = (settings: AppSettings, patch: Partial<AppSettings>) => void;
const runtime = backendState(() => ({
  listeners: new Set<SettingsListener>(),
  writes: Semaphore.makeUnsafe(1),
  last: undefined as AppSettings | undefined,
}));

export function reportsEnabled() {
  return runtime.current().last?.errorReports === true;
}

export function onSettingsChanged(listener: SettingsListener): () => void {
  const { listeners } = runtime.current();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const accountSettings = Effect.gen(function* () {
  if (!getOtterUser()) return (device: AppSettings) => device;
  const imports = yield* canImportPreferences;
  const saved = yield* accountPreferences(SETTING);
  return (device: AppSettings): AppSettings => {
    const base = imports ? device : DEFAULT_SETTINGS;
    const synced = SYNCED_SETTINGS.map((key) => [key, saved.get(key) ?? base[key]]);
    return { ...device, ...Object.fromEntries(synced) };
  };
});

export const readSettings = Effect.gen(function* () {
  const session = preferenceSession();
  const device = yield* settingsFile.read;
  yield* evaluate(session.assertActive);
  return (yield* accountSettings)(device);
});

function notify(settings: AppSettings, patch: Partial<AppSettings>) {
  runtime.current().last = settings;
  if (Object.keys(patch).length)
    for (const listener of runtime.current().listeners) listener(settings, patch);
}

export const followSettings = Effect.gen(function* () {
  const current = yield* readSettings;
  const { last } = yield* runtime;
  if (!last) {
    (yield* runtime).last = current;
    return;
  }
  const patch = Object.fromEntries(
    SYNCED_SETTINGS.filter((key) => JSON.stringify(current[key]) !== JSON.stringify(last[key])).map(
      (key) => [key, current[key]],
    ),
  );
  notify(current, patch);
  return patch;
});

export function syncedSettings(patch: Partial<AppSettings>) {
  return Object.fromEntries(
    Object.entries(patch)
      .filter(([key, value]) => isSyncedSetting(key) && value != null)
      .map(([key, value]) => [SETTING + key, value]),
  );
}

export const changeSettings = Effect.fn("Preferences.changeSettings")(function* (
  change: Partial<AppSettings> | ((settings: AppSettings) => Partial<AppSettings>),
) {
  const session = preferenceSession();
  const commit = Effect.gen(function* () {
    let synced = false;
    const check = () => {
      if (synced) session.assertActive();
    };
    const resolve = yield* accountSettings;
    const { device, patch } = yield* settingsFile.modify((settings) => {
      const patch = typeof change === "function" ? change(resolve(settings)) : change;
      synced = Object.keys(patch).some(isSyncedSetting);
      check();
      const local = session.user
        ? Object.fromEntries(Object.entries(patch).filter(([key]) => !isSyncedSetting(key)))
        : patch;
      const device = Object.keys(local).length ? { ...settings, ...local } : settings;
      return [{ device, patch }, device];
    }, check);
    yield* evaluate(check);
    if (synced && session.user) {
      yield* share(syncedSettings(patch));
      yield* evaluate(check);
    }
    const updated = (yield* accountSettings)(device);
    notify(updated, patch);
    return updated;
  });
  return yield* Semaphore.withPermit((yield* runtime).writes, commit.pipe(Effect.uninterruptible));
});
