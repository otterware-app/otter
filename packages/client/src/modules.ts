import { useSyncExternalStore } from "react";
import {
  type ModuleOverrides,
  type ModuleManifest,
  type ModuleResolution,
  isInstalledPreference,
  serializeModuleOverrides,
  extensionPreference,
  featurePreference,
  parseModuleOverrides,
  resolveModuleVisible,
} from "@otter/contracts/modules";

import { getAccountEntitlements, getLab, subscribeLabs } from "./flags.ts";
import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  type SyncedKey,
  setSyncedPreference,
} from "./preferences.ts";

const KEY = "otter:modules";
const LEGACY_KEY = "otter:extensions:disabled";
const KEYS: ReadonlySet<SyncedKey> = new Set([KEY, LEGACY_KEY]);

export function subscribeModulePreferences(listener: () => void): () => void {
  const offLabs = subscribeLabs(listener);
  const offModules = onSyncedPreferenceChange((key) => {
    if (KEYS.has(key)) listener();
  });
  return () => {
    offLabs();
    offModules();
  };
}

let lastRead: {
  raw: string | null;
  legacy: string | null;
  overrides: ModuleOverrides;
} | null = null;

/** Only bundled module, package and feature choices may follow an account to other devices. */
export function getModuleOverrides(): ModuleOverrides {
  const raw = getSyncedPreference(KEY);
  const legacy = getSyncedPreference(LEGACY_KEY);
  if (lastRead?.raw !== raw || lastRead.legacy !== legacy) {
    lastRead = { raw, legacy, overrides: parseModuleOverrides(raw, legacy) };
  }
  return lastRead.overrides;
}

export function useModuleOverrides(): ModuleOverrides {
  return useSyncExternalStore(subscribeModulePreferences, getModuleOverrides);
}

export function moduleResolution(): ModuleResolution {
  return {
    overrides: getModuleOverrides(),
    labs: (id) => getLab(id) === true,
    entitlements: getAccountEntitlements(),
  };
}

export function isModuleVisible(manifest: ModuleManifest): boolean {
  return resolveModuleVisible(manifest, moduleResolution());
}

export function useModuleVisible(manifest: ModuleManifest): boolean {
  return useSyncExternalStore(subscribeModulePreferences, () => isModuleVisible(manifest));
}

export function setModuleVisible(id: string, visible: boolean): void {
  if (isInstalledPreference(id)) return;
  write({ ...getModuleOverrides(), [id]: visible });
}

export function resetModuleVisible(id: string): void {
  if (isInstalledPreference(id)) return;
  const next = { ...getModuleOverrides() };
  delete next[id];
  write(next);
}

export function setExtensionEnabled(id: string, enabled: boolean): void {
  if (isInstalledPreference(extensionPreference(id))) return;
  write({ ...getModuleOverrides(), [extensionPreference(id)]: enabled });
}

export function setFeatureEnabled(id: string, enabled: boolean): void {
  if (isInstalledPreference(featurePreference(id))) return;
  write({ ...getModuleOverrides(), [featurePreference(id)]: enabled });
}

function write(overrides: ModuleOverrides): void {
  setSyncedPreference(KEY, serializeModuleOverrides(overrides));
}
