import type { ExtensionManifest } from "@otter/contracts/extensions";
import {
  type FlagDefinition,
  LAB_FLAGS_BY_ID,
  type LabFlagId,
  type LabFlagValue,
  type ReleaseTrack,
  resolveLabValue,
} from "@otter/contracts/flags";
import {
  resolveExtensionEnabled,
  type ModuleResolution,
  parseModuleOverrides,
} from "@otter/contracts/modules";

import { backendState } from "./scope.ts";
import { deviceInfo } from "./services.ts";
import { observers } from "./observers.ts";
import {
  getOtterAccountFlags,
  onOtterAccountChange,
  onOtterAccountFlagsChange,
} from "./identity/otter-account.ts";

/** The modules core starts beside what is always on (the Otter account, agents and chats, preferences). */
export type CoreModule = "mail" | "calendar";

export const ALL_MODULES: readonly CoreModule[] = ["mail", "calendar"];

const started = backendState(() => new Set(ALL_MODULES));

export function setModules(modules: readonly CoreModule[]): void {
  const active = started.current();
  active.clear();
  for (const module of modules) active.add(module);
}

export const runs = (module: CoreModule): boolean => started.current().has(module);

const preferencesChanged = observers("extension preferences");
const preferences = backendState(() => ({
  overrides: parseModuleOverrides(null),
  labs: {} as Readonly<Record<string, unknown>>,
}));

function currentPlatform() {
  try {
    return deviceInfo();
  } catch {
    return null;
  }
}

/** What the UI preferences say now, for the synchronous checks below (preferences.ts keeps it). */
export function followUiPreferences(ui: Readonly<Record<string, string>>): void {
  const state = preferences.current();
  state.overrides = parseModuleOverrides(ui["otter:modules"], ui["otter:extensions:disabled"]);
  state.labs = labChoices(ui["otter:labs"]);
  preferencesChanged.notify();
}

const releaseTrack = (): ReleaseTrack => currentPlatform()?.releaseTrack ?? "stable";

function labChoices(raw: string | undefined): Readonly<Record<string, unknown>> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A lab's value: the account's override, else the user's synced choice, else its default. */
export function getCoreLabValue<Id extends LabFlagId>(id: Id): LabFlagValue<Id> {
  const def: FlagDefinition = LAB_FLAGS_BY_ID[id];
  return resolveLabValue(def, {
    userValue: def.scope === "synced" ? preferences.current().labs[id] : undefined,
    accountOverrides: getOtterAccountFlags().flags,
    track: releaseTrack(),
  }) as LabFlagValue<Id>;
}

function resolution(): ModuleResolution {
  return {
    overrides: preferences.current().overrides,
    labs: (lab) => getCoreLabValue(lab) === true,
    entitlements: getOtterAccountFlags().entitlements,
  };
}

export function isUserExtensionEnabled(manifest: ExtensionManifest): boolean {
  return resolveExtensionEnabled(manifest, resolution());
}

/** Hiding a workspace alone leaves the package and its background work active. */
export function onExtensionChange(manifest: ExtensionManifest, change: (enabled: boolean) => void) {
  let enabled = isUserExtensionEnabled(manifest);
  const check = () => {
    const next = isUserExtensionEnabled(manifest);
    if (enabled === next) return;
    enabled = next;
    change(next);
  };
  const dispose = [
    preferencesChanged.subscribe(check),
    onOtterAccountChange(check),
    onOtterAccountFlagsChange(check),
  ];
  return () => {
    for (const unsubscribe of dispose) unsubscribe();
  };
}
