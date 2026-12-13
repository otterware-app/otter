import { isLabFlagId, type LabFlagId } from "./flags.ts";

export type ExtensionManifest = {
  id: string;
  name: string;
  description: string;
  category: ExtensionCategory;
  kind?: ExtensionKind;
  order?: number;
  dataUse: string;
  platforms?: readonly AppPlatform[];
  /** Off until the user turns it on (absent: on). */
  defaultEnabled?: boolean;
  /** A Lab flag that must be on before it runs. */
  lab?: LabFlagId;
  /** An account entitlement it needs. */
  entitlement?: string;
  contributes?: ExtensionContributes;
};

export const EXTENSION_KINDS = ["module", "agent", "connection", "feature"] as const;

export type ExtensionKind = (typeof EXTENSION_KINDS)[number];

export type ExtensionContributes = {
  workspaces?: readonly WorkspaceManifest[];
};

export type WorkspaceManifest = {
  id: string;
  title: string;
};

const RESERVED_WORKSPACES = new Set([
  "all",
  "agents",
  "mail",
  "browser",
  "app",
  "calendar",
  "chats",
  "compose",
  "search",
  "settings",
]);

export const APP_PLATFORMS = ["mac", "linux", "web", "ios"] as const;

export type AppPlatform = (typeof APP_PLATFORMS)[number];

export function runsOn(manifest: ExtensionManifest, platform: AppPlatform): boolean {
  return !manifest.platforms || manifest.platforms.includes(platform);
}

export const EXTENSION_CATEGORIES = {
  mail: "Mail",
  drive: "Drive",
  accounting: "Accounting",
  integration: "Integrations",
  connection: "Connections",
  agent: "Agents",
} as const;

export type ExtensionCategory = keyof typeof EXTENSION_CATEGORIES;

export function extensionManifest(pkg: { otter?: unknown }): ExtensionManifest {
  const m = pkg.otter as Partial<Record<keyof ExtensionManifest, unknown>> | undefined;
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (!m || !text(m.id) || !text(m.name) || !text(m.description) || !text(m.dataUse))
    throw new Error("An extension's package.json needs otter.id, name, description and dataUse.");
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(String(m.id)))
    throw new Error("Extension ids must be lowercase words separated by hyphens.");
  if (typeof m.category !== "string" || !Object.hasOwn(EXTENSION_CATEGORIES, m.category))
    throw new Error(
      `${String(m.id)}: otter.category is mail, drive, accounting, integration, connection or agent.`,
    );
  const platforms = m.platforms;
  if (
    platforms !== undefined &&
    (!Array.isArray(platforms) ||
      platforms.length === 0 ||
      new Set(platforms).size !== platforms.length ||
      !platforms.every((p) => (APP_PLATFORMS as readonly unknown[]).includes(p)))
  )
    throw new Error(`${String(m.id)}: otter.platforms lists ${APP_PLATFORMS.join(", ")}.`);
  const { kind, order, defaultEnabled, lab, entitlement } = m;
  if (
    order !== undefined &&
    (typeof order !== "number" || !Number.isSafeInteger(order) || order < 0)
  )
    throw new Error("otter.order must be a non-negative integer.");
  if (kind !== undefined && !(EXTENSION_KINDS as readonly unknown[]).includes(kind))
    throw new Error(`${String(m.id)}: otter.kind is ${EXTENSION_KINDS.join(", ")}.`);
  if (defaultEnabled !== undefined && typeof defaultEnabled !== "boolean")
    throw new Error(`${String(m.id)}: otter.defaultEnabled is true or false.`);
  if (lab !== undefined && (typeof lab !== "string" || !isLabFlagId(lab)))
    throw new Error(`${String(m.id)}: otter.lab is the id of a flag in LAB_FLAGS.`);
  if (entitlement !== undefined && !text(entitlement))
    throw new Error(`${String(m.id)}: otter.entitlement is a name.`);
  const contributes = readContributes(String(m.id), m.contributes);
  return {
    id: m.id as string,
    name: m.name as string,
    description: m.description as string,
    category: m.category as ExtensionCategory,
    ...(order !== undefined ? { order } : {}),
    ...(kind !== undefined ? { kind: kind as ExtensionKind } : {}),
    dataUse: m.dataUse as string,
    ...(platforms ? { platforms: platforms as AppPlatform[] } : {}),
    ...(defaultEnabled !== undefined ? { defaultEnabled } : {}),
    ...(lab !== undefined ? { lab } : {}),
    ...(entitlement !== undefined ? { entitlement: entitlement as string } : {}),
    ...(contributes ? { contributes } : {}),
  };
}

function readContributes(id: string, value: unknown): ExtensionContributes | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("otter.contributes must be an object.");
  const workspaces = (value as { workspaces?: unknown } | null)?.workspaces;
  if (workspaces === undefined) return {};
  if (!Array.isArray(workspaces)) throw new Error(`${id}: otter.contributes.workspaces is a list.`);
  const used = new Set<string>();
  return {
    workspaces: workspaces.map((w: Partial<WorkspaceManifest> | null) => {
      if (
        typeof w?.id !== "string" ||
        !/^[a-z]+$/.test(w.id) ||
        RESERVED_WORKSPACES.has(w.id) ||
        typeof w.title !== "string" ||
        !w.title.trim()
      )
        throw new Error(
          `${id}: each workspace has a lowercase id (not ${[...RESERVED_WORKSPACES].join(", ")}) and a title.`,
        );
      if (used.has(w.id)) throw new Error("Duplicate workspace " + w.id);
      used.add(w.id);
      return { id: w.id, title: w.title };
    }),
  };
}
