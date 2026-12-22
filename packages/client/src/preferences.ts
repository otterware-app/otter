import { OLD_THEME_KEYS, previousTheme, UI_PREFERENCE_FIELDS } from "@otter/contracts/operations";
import { ipc, listen } from "./bridge.ts";
import { trackSetting } from "./usage.ts";
import { host } from "./host.ts";

const SYNCED_KEYS = UI_PREFERENCE_FIELDS.keys;

/** A preference that follows the Otter account to each device (core's `preferences:*`). */
export type SyncedKey = (typeof SYNCED_KEYS)[number];

type UiPreferences = Partial<Record<string, string>>;

const isSynced = (key: string): key is SyncedKey =>
  (SYNCED_KEYS as readonly string[]).includes(key);

const OWNER_KEY = "otter:preferences-owner";
const changes = new Set<(key: SyncedKey) => void>();
const arrivals = new Set<(key: SyncedKey, value: string) => void>();

function view(
  owner?: string | null,
  early = new Map<SyncedKey, { marker: string | null; value: string }>(),
) {
  return {
    owner,
    settled: new Set<SyncedKey>(),
    early,
    writes: new Map<SyncedKey, { pending: boolean }>(),
    arrived: undefined as UiPreferences | undefined,
    loading: undefined as Promise<void> | undefined,
  };
}

let current = view();
let stop: (() => void) | undefined;

function ownsStorage(): boolean {
  const marker = host().storage.get(OWNER_KEY);
  return current.owner === undefined ? !marker : marker === (current.owner ?? "");
}

export function getSyncedPreference(key: SyncedKey): string | null {
  if (current.owner === undefined && stop) return current.early.get(key)?.value ?? null;
  return ownsStorage() ? host().storage.get(key) || null : null;
}

function notify(key: SyncedKey): void {
  for (const listener of changes) listener(key);
}

function arrive(key: SyncedKey, value: string): void {
  if (value === host().storage.get(key)) return;
  host().storage.set(key, value);
  for (const listener of arrivals)
    listener(key, key === "otter:theme-source" && !value ? "system" : value);
  notify(key);
}

export function setSyncedPreference(key: SyncedKey, value: string): void {
  if (current.owner === undefined && stop)
    current.early.set(key, { marker: host().storage.get(OWNER_KEY), value });
  else {
    if (!ownsStorage()) return;
    host().storage.set(key, value);
    save(key, value);
  }
  trackSetting(key, value);
  notify(key);
}

function save(key: SyncedKey, value: string, missing = false): void {
  const session = current;
  session.settled.add(key);
  session.early.delete(key);
  // An import only fills a gap. A saved choice arriving during it always wins.
  const write = { pending: !missing };
  session.writes.set(key, write);
  const latest = () => current === session && session.writes.get(key) === write && ownsStorage();
  void ipc("preferences:setUi", {
    key,
    value,
    ...(session.owner !== undefined && { owner: session.owner }),
    ...(missing && { missing: true }),
  })
    .catch(async (error) => {
      if (!latest()) return;
      write.pending = false;
      console.warn("Couldn't save UI preference", error);
      try {
        const ui = await ipc("preferences:getUi");
        if (
          latest() &&
          (ui[UI_PREFERENCE_FIELDS.owner] ?? null) === session.owner &&
          host().storage.get(key) === value
        )
          arrive(key, ui[key] ?? "");
      } catch (error) {
        console.warn("Couldn't reload UI preference", error);
      }
    })
    .finally(() => {
      if (session.writes.get(key) === write) session.writes.delete(key);
    });
}

/** Hears a synced preference change: set here, in another window, or on another device. */
export function onSyncedPreferenceChange(listener: (key: SyncedKey) => void): () => void {
  changes.add(listener);
  return () => changes.delete(listener);
}

/** Hears another device's choice, or the startup snapshot's, once it's stored here. */
export function onSyncedPreferenceArrival(
  listener: (key: SyncedKey, value: string) => void,
): () => void {
  arrivals.add(listener);
  return () => arrivals.delete(listener);
}

/** A host whose windows share its storage tells the client of another window's change. */
export function syncedPreferenceChanged(key: string): void {
  if (key === OWNER_KEY) {
    for (const name of SYNCED_KEYS) notify(name);
    return;
  }
  if (!isSynced(key) || (current.owner !== undefined && !ownsStorage())) return;
  current.settled.add(key);
  current.early.delete(key);
  current.writes.delete(key);
  notify(key);
}

function selectStorage(owner: string | null, canImport: boolean): void {
  const storage = host().storage;
  const previous = storage.get(OWNER_KEY);
  const verified = current.owner !== undefined;
  current.owner = owner;
  if ((previous ? previous === owner : canImport) && !storage.get("otter:theme")) {
    const theme = previousTheme((name) => storage.get(name));
    if (theme) storage.set("otter:theme", theme);
  }
  for (const key of OLD_THEME_KEYS) if (storage.get(key)) storage.set(key, "");
  if (previous !== (owner ?? "")) {
    // Mail and Calendar also read the bare keys directly. Clear the previous
    // account's mirror before marking it as belonging to the next one.
    if (previous || !canImport) {
      current.settled.clear();
      for (const key of SYNCED_KEYS) if (storage.get(key)) arrive(key, "");
    }
    storage.set(OWNER_KEY, owner ?? "");
  }
  if (!verified)
    for (const key of SYNCED_KEYS)
      if (storage.get(key) && (previous || !current.settled.has(key))) notify(key);
}

const snapshotOwner = (ui: UiPreferences) => ui[UI_PREFERENCE_FIELDS.owner] ?? null;

const isForAnotherOwner = (ui: UiPreferences) =>
  current.owner !== undefined && current.owner !== snapshotOwner(ui);

function take(key: SyncedKey, value: string): void {
  current.settled.add(key);
  current.writes.delete(key);
  arrive(key, value);
}

function applyChanges(ui: UiPreferences): void {
  if (isForAnotherOwner(ui)) return;
  if (current.owner === undefined || !ownsStorage()) {
    current.arrived = ui;
    return;
  }
  for (const key of SYNCED_KEYS) {
    const value = ui[key];
    if (value !== undefined && !current.writes.get(key)?.pending) take(key, value);
  }
}

function applySnapshot(snapshot: UiPreferences): void {
  if (isForAnotherOwner(snapshot)) return;
  const owner = snapshotOwner(snapshot);
  const canImport = snapshot[UI_PREFERENCE_FIELDS.canImport] !== "false";
  selectStorage(owner, canImport);
  replayEarlyChoices(owner, canImport);
  const ui = { ...snapshot, ...takeArrivedFor(owner) };
  if (!ownsStorage()) return;
  for (const key of SYNCED_KEYS) {
    if (current.writes.get(key)?.pending || current.settled.has(key)) continue;
    const value = ui[key];
    if (value !== undefined) take(key, value);
    else fillGapFromHere(key, canImport);
  }
}

function replayEarlyChoices(owner: string | null, canImport: boolean): void {
  for (const [key, { marker, value }] of current.early) {
    const sameOwner = marker ? marker === owner : canImport;
    if (sameOwner) {
      arrive(key, value);
      save(key, value);
    } else notify(key);
  }
  current.early.clear();
}

function takeArrivedFor(owner: string | null): UiPreferences | undefined {
  const { arrived } = current;
  current.arrived = undefined;
  return arrived && snapshotOwner(arrived) === owner ? arrived : undefined;
}

function fillGapFromHere(key: SyncedKey, canImport: boolean): void {
  const here = getSyncedPreference(key);
  if (!here) return;
  if (canImport) save(key, here, true);
  else arrive(key, "");
}

function load(initialize = false) {
  void loadSyncedPreferences(initialize).catch((err) =>
    console.warn("Couldn't load UI preferences", err),
  );
}

function watch(initialize: boolean) {
  const offAccount = listen("otter:state", ({ user, accountDataId }) => {
    const owner = user ? (accountDataId ?? null) : null;
    if (owner === current.owner) return;
    current = view(owner, current.owner === undefined ? current.early : undefined);
    const stored = host().storage.get(OWNER_KEY);
    if (stored && stored !== owner) selectStorage(owner, false);
    for (const key of SYNCED_KEYS) notify(key);
    load(initialize);
  });
  const offUi = listen("preferences:uiChanged", applyChanges);
  return () => {
    offAccount();
    offUi();
  };
}

/** A browser awaits this before it renders, so its first render wears the saved palette. */
export function loadSyncedPreferences(initialize = false): Promise<void> {
  stop ??= watch(initialize);
  const session = current;
  if (session.loading) return session.loading;
  const marker = host().storage.get(OWNER_KEY);
  session.loading = ipc("preferences:getUi", { initialize })
    .then((ui) => {
      if (current !== session) return current.loading;
      const stored = host().storage.get(OWNER_KEY);
      if (stored !== marker && stored !== (snapshotOwner(ui) ?? "")) return;
      applySnapshot(ui);
    })
    .catch((error) => {
      session.loading = undefined;
      if (current !== session) return current.loading;
      throw error;
    });
  return session.loading;
}

export function startSyncedPreferences(): () => void {
  load();
  return () => {
    stop?.();
    stop = undefined;
    current = view();
  };
}
