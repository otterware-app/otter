import * as S from "effect/Schema";
import {
  APP_PLATFORMS,
  EXTENSION_API_VERSION,
  type AppPlatform,
  type CommonContributions,
  type Contribution,
  type ExtensionManifestBase,
} from "@otterware/sdk";
import { APP_SETTINGS_PANES } from "./shell.ts";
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

const text = S.Trim.check(S.isMinLength(1));
const id = S.String.check(S.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/));
const order = S.Natural;
const contribution = S.Struct({
  id: S.String.check(S.isPattern(/^[a-z][a-z0-9_:-]*$/)),
  title: text,
});

const moduleContribution = S.Struct({
  ...contribution.fields,
  id,
  home: text,
  description: S.optional(text),
  order: S.optional(order),
  defaultEnabled: S.optional(S.Boolean),
  toggleable: S.optional(S.Boolean),
});

const unique = (items: readonly Contribution[]) =>
  new Set(items.map((entry) => entry.id)).size === items.length;
const list = S.optional(
  S.mutable(S.Array(contribution))
    .check(S.isMinLength(1))
    .check(S.makeFilter(unique, { message: "Duplicate contribution id" })),
);
const contributes = S.Struct({
  modules: S.optional(
    S.mutable(S.Array(moduleContribution))
      .check(S.isMinLength(1))
      .check(S.makeFilter(unique, { message: "Duplicate module id" })),
  ),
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

const bundled = S.Struct({
  apiVersion: S.Literal(EXTENSION_API_VERSION),
  id,
  name: text,
  description: text,
  dataUse: text,
  order: S.optional(order),
  defaultEnabled: S.optional(S.Boolean),
  lab: S.optional(S.String.pipe(S.refine(isLabFlagId))),
  entitlement: S.optional(text),
  platforms: S.optional(
    S.mutable(S.Array(S.Literals(APP_PLATFORMS)))
      .check(S.isMinLength(1))
      .check(S.makeFilter((p) => new Set(p).size === p.length, { message: "Duplicate platform" })),
  ),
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
const readBundled = S.decodeUnknownSync(bundled, { onExcessProperty: "error" });

/** Bundled capabilities are reviewed at build time. Imported artifacts use the restricted SDK parser. */
export function extensionManifest(pkg: { otter?: unknown }): ExtensionManifest {
  const manifest = readBundled(pkg.otter);
  for (const { id } of manifest.contributes.modules ?? []) {
    if (id.startsWith("ext-") || reserved.has(id) || (builtin.has(id) && manifest.id !== id))
      throw new Error("Reserved module route " + id);
  }
  return manifest;
}
