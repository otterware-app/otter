import { useSyncExternalStore } from "react";
import {
  type ModuleOverrides,
  type ModuleManifest,
  type ModuleResolution,
  changeModuleVisibility,
  extensionPreference,
  featurePreference,
  parseModuleOverrides,
  resolveModuleVisible,
} from "@otter/contracts/modules";

import { getAccountEntitlements, getLab, getReleaseTrack, subscribeLabs } from "./flags.ts";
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

const installed = (id: string) => id.startsWith("ext-") || id.includes(".");

/** Only bundled module, package and feature choices may follow an account to other devices. */
export function getModuleOverrides(): ModuleOverrides {
  const raw = getSyncedPreference(KEY);
  const legacy = getSyncedPreference(LEGACY_KEY);
  if (lastRead?.raw !== raw || lastRead.legacy !== legacy) {
    const stored = parseModuleOverrides(raw, legacy);
    for (const id of Object.keys(stored)) if (installed(id)) delete stored[id];
    lastRead = { raw, legacy, overrides: stored };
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
    track: getReleaseTrack(),
  };
}

export function isModuleVisible(manifest: ModuleManifest): boolean {
  return resolveModuleVisible(manifest, moduleResolution());
}

export function useModuleVisible(manifest: ModuleManifest): boolean {
  return useSyncExternalStore(subscribeModulePreferences, () => isModuleVisible(manifest));
}

export function setModuleVisible(id: string, visible: boolean): void {
  if (installed(id)) return;
  write(changeModuleVisibility(getModuleOverrides(), id, visible));
}

export function resetModuleVisible(id: string): void {
  if (installed(id)) return;
  write(changeModuleVisibility(getModuleOverrides(), id, undefined));
}

export function setExtensionEnabled(id: string, enabled: boolean): void {
  if (installed(extensionPreference(id))) return;
  write({ ...getModuleOverrides(), [extensionPreference(id)]: enabled });
}

export function setFeatureEnabled(id: string, enabled: boolean): void {
  if (installed(featurePreference(id))) return;
  write({ ...getModuleOverrides(), [featurePreference(id)]: enabled });
}

function write(overrides: ModuleOverrides): void {
  setSyncedPreference(KEY, JSON.stringify(overrides));
}
