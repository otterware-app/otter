import { useSyncExternalStore } from "react";
import { runsOn, type AppPlatform } from "@otter/contracts/extensions";
import {
  extensionPreference,
  isUnlocked,
  resolveExtensionEnabled,
  resolveFeatureEnabled,
  resolveModuleVisible,
  type ModuleResolution,
} from "@otter/contracts/modules";
import { moduleResolution, subscribeModulePreferences } from "@otter/client/modules";
import {
  installedPreferences,
  subscribeInstalledPreferences,
} from "../modules/installed-preferences";
import { registerContributions, type MailContribution } from "./contributions";
import { EXTENSIONS } from "./builtins";
import type { AgentContribution, UiExtension } from "./types";

export { EXTENSIONS };
export { setExtensionEnabled, setFeatureEnabled } from "@otter/client/modules";

export function appPlatform(): AppPlatform {
  const platform = window.desktopBridge.platform;
  return platform === "web" ? "web" : platform === "darwin" ? "mac" : "linux";
}

type Catalog = ReturnType<typeof registerContributions>;
let catalog: Catalog | undefined;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;
let stale = true;

function invalidate() {
  stale = true;
  for (const listener of listeners) listener();
}

function publish(next: Catalog) {
  catalog = next;
  last = undefined;
  invalidate();
}

export function replaceCatalogExtensions(active: readonly UiExtension[]): () => void {
  for (const extension of active) {
    if (extension.modules?.some((surface) => "mode" in surface))
      throw new Error("Installed modules must use workspace navigation");
    if (
      [extension, ...(extension.mailFeatures ?? [])].some(
        (entry) => entry.useMessageBody || entry.useMessageNote || entry.useConversation,
      )
    )
      throw new Error("Only bundled components can register mail hooks");
  }
  const next = registerContributions([...EXTENSIONS, ...active]);
  publish(next);
  return () => {
    if (catalog === next) publish(registerContributions(EXTENSIONS));
  };
}

export function subscribeModuleState(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) {
    stale = true;
    const stopModules = subscribeModulePreferences(invalidate);
    const stopInstalled = subscribeInstalledPreferences(invalidate);
    stop = () => {
      stopModules();
      stopInstalled();
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}

function resolve(
  catalog: Catalog,
  available: readonly UiExtension[],
  resolution: ModuleResolution,
  hidden: readonly string[] | undefined,
) {
  const { overrides } = resolution;
  const offered = new Set(available.map((entry) => entry.manifest.id));
  const enabled = available.filter(({ manifest }) => resolveExtensionEnabled(manifest, resolution));
  const active = new Set(enabled.map((entry) => entry.manifest.id));
  const disabled = new Set(
    catalog.extensions.map(({ manifest }) => manifest.id).filter((id) => !active.has(id)),
  );
  const disabledFeatures = new Set<string>();
  const mail = catalog.mail.filter(({ id, owner, optional }) => {
    const enabled = active.has(owner) && (!optional || resolveFeatureEnabled(id, overrides));
    if (optional && !enabled) disabledFeatures.add(id);
    return enabled;
  });

  // An opt-in package is enabled from Modules. Explicit package switches live under Accounts.
  const availableModules = catalog.modules.filter(
    ({ owner }) => offered.has(owner.id) && overrides[extensionPreference(owner.id)] !== false,
  );
  const enabledModules = availableModules.filter(
    ({ owner, manifest }) =>
      active.has(owner.id) &&
      (manifest.defaultEnabled !== false || resolveModuleVisible(manifest, resolution)),
  );
  const visibleModules = enabledModules.filter(({ manifest, owner }) =>
    owner.permissions ? !hidden?.includes(manifest.id) : resolveModuleVisible(manifest, resolution),
  );
  return {
    catalog,
    hidden,
    overrides,
    available,
    enabled,
    active,
    disabled,
    disabledFeatures,
    mail,
    availableModules,
    enabledModules,
    visibleModules,
  };
}

let last: ReturnType<typeof resolve> | undefined;

export function extensionState() {
  // Hooks and synchronous route lookups share a snapshot while preference changes are observed.
  if (stop && !stale && last) return last;
  const source = (catalog ??= registerContributions(EXTENSIONS));
  const resolution = moduleResolution();
  const hidden = installedPreferences()?.hidden;
  const platform = appPlatform();
  const available = source.extensions.filter(
    ({ manifest, available }) =>
      runsOn(manifest, platform) && isUnlocked(manifest, resolution) && (available?.() ?? true),
  );
  stale = false;
  if (
    last &&
    last.catalog === source &&
    last.hidden === hidden &&
    last.overrides === resolution.overrides &&
    last.available.length === available.length &&
    last.available.every((entry, index) => available[index] === entry)
  )
    return last;
  return (last = resolve(source, available, resolution, hidden));
}

export function useExtensionState() {
  return useSyncExternalStore(subscribeModuleState, extensionState);
}

export function availableExtensions(): readonly UiExtension[] {
  return extensionState().available;
}

export function extensionEnabled(id: string): boolean {
  return extensionState().active.has(id);
}

export function featureEnabled(id: string): boolean {
  return extensionState().mail.some((entry) => entry.optional && entry.id === id);
}

export function useDisabledExtensions(): ReadonlySet<string> {
  return useExtensionState().disabled;
}

export function useDisabledMailFeatures(): ReadonlySet<string> {
  return useExtensionState().disabledFeatures;
}

export function useEnabledMailContributions(): readonly MailContribution[] {
  return useExtensionState().mail;
}

export function useEnabledExtensions(): readonly UiExtension[] {
  return useExtensionState().enabled;
}

function provider(extensions: readonly UiExtension[], kind: string): UiExtension | undefined {
  return extensions.find(
    ({ manifest, agent }) =>
      agent && manifest.contributes.agentTypes?.some((type) => type.id === kind),
  );
}

export function agentExtension(kind: string): UiExtension | undefined {
  return provider(extensionState().enabled, kind);
}

export function useAgentExtension(kind: string): UiExtension | undefined {
  return provider(useEnabledExtensions(), kind);
}

export function agentContribution(kind: string): AgentContribution | undefined {
  return agentExtension(kind)?.agent;
}
