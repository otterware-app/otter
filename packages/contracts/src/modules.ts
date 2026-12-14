import type { AppPlatform, ExtensionManifest, ModuleContribution } from "./extensions.ts";
import type { LabFlagId } from "./flags.ts";

import {
  extensionPreference,
  featurePreference,
  type ModuleOverrides,
} from "./module-preferences.ts";
export * from "./module-preferences.ts";

type Availability = {
  lab?: LabFlagId;
  entitlement?: string;
};

export type ModuleManifest = ModuleContribution &
  Availability & {
    description: string;
    platforms?: readonly AppPlatform[];
  };

export function extensionModules(manifest: ExtensionManifest): readonly ModuleManifest[] {
  return (manifest.contributes.modules ?? []).map((module) => ({
    ...module,
    description: module.description ?? manifest.description,
    platforms: manifest.platforms,
    defaultEnabled: manifest.defaultEnabled === false ? false : module.defaultEnabled,
    lab: manifest.lab,
    entitlement: manifest.entitlement,
  }));
}

export type ModuleResolution = {
  overrides: ModuleOverrides;
  labs: (id: LabFlagId) => boolean;
  entitlements: ReadonlySet<string>;
};

export function isUnlocked(
  { entitlement, lab }: Availability,
  { entitlements, labs }: ModuleResolution,
): boolean {
  return (
    (entitlement === undefined || entitlements.has(entitlement)) && (lab === undefined || labs(lab))
  );
}

export function resolveModuleVisible(
  manifest: ModuleManifest,
  resolution: ModuleResolution,
): boolean {
  if (!isUnlocked(manifest, resolution)) return false;
  if (manifest.toggleable === false) return true;
  return choice(resolution.overrides, manifest.id) ?? manifest.defaultEnabled ?? true;
}

export function resolveExtensionEnabled(
  manifest: ExtensionManifest,
  resolution: ModuleResolution,
): boolean {
  if (!isUnlocked(manifest, resolution)) return false;
  const { overrides } = resolution;
  const explicit = choice(overrides, extensionPreference(manifest.id));
  if (explicit === false) return false;
  if (manifest.defaultEnabled === false && manifest.contributes.modules?.length) {
    // Opt-in packages like Accounting require one of their modules to be switched on.
    return manifest.contributes.modules.some(({ id }) => choice(overrides, id) === true);
  }
  return explicit ?? manifest.defaultEnabled ?? true;
}

export function resolveFeatureEnabled(id: string, overrides: ModuleOverrides): boolean {
  return choice(overrides, featurePreference(id)) ?? true;
}

function choice(overrides: ModuleOverrides, key: string): boolean | undefined {
  return Object.hasOwn(overrides, key) ? overrides[key] : undefined;
}
