import type { AppPlatform, ExtensionManifest, ModuleContribution } from "./extensions.ts";
import type { LabFlagId, ReleaseTrack } from "./flags.ts";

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

/** Bare module IDs retain installed sidebar visibility choices. */
export type ModuleOverrides = Readonly<Record<string, boolean>>;

export type ModuleResolution = {
  overrides: ModuleOverrides;
  labs: (id: LabFlagId) => boolean;
  entitlements: ReadonlySet<string>;
  track: ReleaseTrack;
};

// Keep this list fixed. Adding a workspace must never change a package's preference key.
const previousSwitches = new Map([
  ["otter-drive", "drive"],
  ["otter-accounting", "accounting"],
  ["todoist", "todoist"],
]);

const previousFeatures = new Set(["sign-in-codes", "calendar-invites", "translation"]);

export const extensionPreference = (id: string) => `extension:${id}`;
export const featurePreference = (id: string) => `feature:${id}`;

export function parseModuleOverrides(
  raw: string | null | undefined,
  legacyDisabledRaw?: string | null,
): Record<string, boolean> {
  const stored = parseJson(raw);
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    return Object.fromEntries(
      Object.entries(stored).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  }
  const disabled = parseJson(legacyDisabledRaw);
  if (!Array.isArray(disabled) || !disabled.every((entry) => typeof entry === "string")) return {};
  return Object.fromEntries(
    disabled.flatMap((id) => [
      [id, false],
      [previousSwitches.get(id) ?? id, false],
    ]),
  );
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return;
  try {
    return JSON.parse(raw);
  } catch {
    return;
  }
}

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
  const previous = previousSwitches.get(manifest.id);
  return (
    explicit ??
    (previous ? (choice(overrides, previous) ?? choice(overrides, manifest.id)) : undefined) ??
    manifest.defaultEnabled ??
    true
  );
}

export function resolveFeatureEnabled(id: string, overrides: ModuleOverrides): boolean {
  return (
    choice(overrides, featurePreference(id)) ??
    (previousFeatures.has(id) ? choice(overrides, id) : undefined) ??
    true
  );
}

function choice(overrides: ModuleOverrides, key: string): boolean | undefined {
  return Object.hasOwn(overrides, key) ? overrides[key] : undefined;
}

export function changeModuleVisibility(
  overrides: ModuleOverrides,
  id: string,
  visible: boolean | undefined,
): ModuleOverrides {
  const next = { ...overrides };
  if (visible === undefined) delete next[id];
  else next[id] = visible;
  if (id === "drive") {
    // Earlier clients used a single switch, so stamp the package choice before hiding Drive.
    const key = extensionPreference("otter-drive");
    delete next["otter-drive"];
    if (visible === false && overrides[id] !== false) next[key] ??= true;
    if (visible === undefined && next[key] === true) delete next[key];
  }
  return next;
}
