import {
  APP_PLATFORMS,
  EXTENSION_API_VERSION,
  type AppPlatform,
  type CommonContributions,
  type Contribution,
  type ExtensionManifestBase,
} from "@otterware/sdk";
import { APP_SETTINGS_PANES } from "./shell.ts";
import { z } from "zod";
import { isLabFlagId, type LabFlagId } from "./flags.ts";

export { APP_PLATFORMS, type AppPlatform };

export type ModuleContribution = Contribution & {
  home: string;
  description?: string;
  order?: number;
  defaultEnabled?: boolean;
  toggleable?: boolean;
};

export type ExtensionContributes = Omit<CommonContributions, "modules"> & {
  modules?: readonly ModuleContribution[];
  agentTypes?: readonly Contribution[];
  messageCards?: readonly Contribution[];
  messageBodies?: readonly Contribution[];
  search?: readonly Contribution[];
};

export type ExtensionManifest = ExtensionManifestBase<ExtensionContributes> & {
  order?: number;
  defaultEnabled?: boolean;
  lab?: LabFlagId;
  entitlement?: string;
};

export function runsOn(
  manifest: Pick<ExtensionManifest, "platforms">,
  platform: AppPlatform,
): boolean {
  return !manifest.platforms || manifest.platforms.includes(platform);
}

const text = z.string().trim().min(1);
const id = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const order = z.number().int().nonnegative();
const contribution = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_:-]*$/),
  title: text,
});

const moduleContribution = contribution.extend({
  id,
  home: text,
  description: text.optional(),
  order: order.optional(),
  defaultEnabled: z.boolean().optional(),
  toggleable: z.boolean().optional(),
});

const unique = (items: readonly Contribution[]) =>
  new Set(items.map((entry) => entry.id)).size === items.length;
const list = z.array(contribution).min(1).refine(unique, "Duplicate contribution id").optional();
const contributes = z.strictObject({
  modules: z.array(moduleContribution).min(1).refine(unique, "Duplicate module id").optional(),
  agentTypes: list,
  connectionProviders: list,
  commands: list,
  messageCards: list,
  messageBodies: list,
  messageActions: list,
  search: list,
  settings: list,
  tools: list,
});

const bundled = z.strictObject({
  apiVersion: z.literal(EXTENSION_API_VERSION),
  id,
  name: text,
  description: text,
  dataUse: text,
  order: order.optional(),
  defaultEnabled: z.boolean().optional(),
  lab: z.string().refine(isLabFlagId).optional(),
  entitlement: text.optional(),
  platforms: z
    .array(z.enum(APP_PLATFORMS))
    .min(1)
    .refine((p) => new Set(p).size === p.length, "Duplicate platform")
    .optional(),
  contributes,
});

const reserved = new Set([
  ...APP_SETTINGS_PANES,
  "all",
  "app",
  "chats",
  "compose",
  "search",
  "settings",
  "integrations",
]);
const builtin = new Set(["mail", "calendar", "agents", "browser"]);

/** Bundled capabilities are reviewed at build time. Imported artifacts use the restricted SDK parser. */
export function extensionManifest(pkg: { otter?: unknown }): ExtensionManifest {
  const manifest = bundled.parse(pkg.otter);
  for (const { id } of manifest.contributes.modules ?? []) {
    if (id.startsWith("ext-") || reserved.has(id) || (builtin.has(id) && manifest.id !== id))
      throw new Error("Reserved module route " + id);
  }
  return manifest;
}
