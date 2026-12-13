import type { AppPlatform, ExtensionManifest } from "./extensions.ts";
import type { LabFlagId, ReleaseTrack } from "./flags.ts";

export type ModuleId = string;

/** A module of the app (Mail, Calendar, Drive…): a mode in the left rail, at `/<id>/<home>`. */
export type ModuleManifest = {
  id: ModuleId;
  title: string;
  description: string;
  home: string;
  platforms?: readonly AppPlatform[];
  /** Defaults to true. Set false for niche/opt-in modules (e.g. Accounting). */
  defaultEnabled?: boolean;
  /** Whether users can turn this module off in Settings → Modules (defaults to true). */
  toggleable?: boolean;
  /** Optional Lab flag that must be turned on before this module becomes available. */
  lab?: LabFlagId;
  /** Optional account entitlement required for this module. */
  entitlement?: string;
};

/** An extension with a single workspace shares that workspace's settings key. */
export function extensionModule(manifest: ExtensionManifest): ModuleManifest {
  const { name, description, platforms, defaultEnabled, lab, entitlement } = manifest;
  const workspaces = manifest.contributes?.workspaces;
  const id = workspaces?.length === 1 ? workspaces[0]!.id : manifest.id;
  return { id, title: name, description, home: "", platforms, defaultEnabled, lab, entitlement };
}

export const BUILTIN_MODULE_MANIFESTS = [
  {
    id: "mail",
    title: "Mail",
    description: "Your Gmail, Outlook and IMAP mailboxes.",
    home: "INBOX",
    defaultEnabled: true,
    toggleable: true,
  },
  {
    id: "calendar",
    title: "Calendar",
    description: "Your Google and Outlook calendars.",
    home: "week",
    defaultEnabled: true,
    toggleable: true,
  },
  {
    id: "drive",
    title: "Drive",
    description: "Otter Drive: what you and your agents make, to keep and share.",
    home: "home",
    defaultEnabled: true,
    toggleable: true,
  },
  {
    id: "browser",
    title: "Browser",
    description: "A browser beside your work, that your agents can use too.",
    home: "home",
    platforms: ["mac", "linux"],
    defaultEnabled: true,
    toggleable: true,
  },
  {
    id: "agents",
    title: "Agents",
    description: "Chats with your agents, and what they run on a schedule.",
    home: "new",
    defaultEnabled: true,
    toggleable: true,
  },
] as const satisfies readonly ModuleManifest[];

/** Each module the user turned on or off, by id; absent: its default. */
export type ModuleEnableOverrides = Readonly<Record<string, boolean>>;

/** Extension ids from before modules whose module has another id. */
const LEGACY_MODULE_IDS: Readonly<Record<string, ModuleId>> = { "otter-drive": "drive" };

/**
 * The stored `otter:modules` overrides; until they're first written, what
 * `otter:extensions:disabled` (a list of extension ids turned off) said before them, so a
 * module turned off then stays off.
 */
export function parseModuleOverrides(
  raw: string | null | undefined,
  legacyDisabledRaw?: string | null,
): Record<string, boolean> {
  const stored = parseJson(raw, isRecord);
  const overrides: Record<string, boolean> = {};
  if (stored) {
    for (const [id, enabled] of Object.entries(stored))
      if (typeof enabled === "boolean") overrides[id] = enabled;
    return overrides;
  }
  for (const id of parseJson(legacyDisabledRaw, isStringArray) ?? []) {
    overrides[id] = false;
    const moduleId = LEGACY_MODULE_IDS[id];
    if (moduleId) overrides[moduleId] = false;
  }
  return overrides;
}

export type ModuleResolution = {
  overrides: ModuleEnableOverrides;
  labs: (id: LabFlagId) => boolean;
  entitlements: ReadonlySet<string>;
  track: ReleaseTrack;
};

/** Off without its entitlement or lab; on when it can't be turned off; else the user's choice or its default. */
export function resolveModuleEnabled(
  manifest: ModuleManifest,
  { overrides, labs, entitlements }: ModuleResolution,
): boolean {
  if (manifest.entitlement !== undefined && !entitlements.has(manifest.entitlement)) return false;
  if (manifest.lab !== undefined && !labs(manifest.lab)) return false;
  if (manifest.toggleable === false) return true;
  return overrides[manifest.id] ?? manifest.defaultEnabled ?? true;
}

function parseJson<T>(raw: string | null | undefined, valid: (v: unknown) => v is T): T | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
