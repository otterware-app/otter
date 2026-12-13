import { useMemo, useSyncExternalStore } from "react";

import { runsOn, type AppPlatform } from "@otter/contracts/extensions";
import { extensionModule } from "@otter/contracts/modules";

import { subscribeLabs } from "@otter/client/flags";
import { getModuleOverrides, isModuleEnabled, setModuleEnabled } from "@otter/client/modules";
import { onSyncedPreferenceChange } from "@otter/client/preferences";
import type { AgentContribution, UiExtension } from "./types";

import { EXTENSIONS } from "./builtins";

export { EXTENSIONS };

export function appPlatform(): AppPlatform {
  const platform = window.desktopBridge.platform;
  return platform === "web" ? "web" : platform === "darwin" ? "mac" : "linux";
}

export function availableExtensions(): readonly UiExtension[] {
  return EXTENSIONS.filter((e) => runsOn(e.manifest, appPlatform()) && (e.available?.() ?? true));
}

const modules = new Map(EXTENSIONS.map(({ manifest }) => [manifest.id, extensionModule(manifest)]));

export function extensionModuleId(id: string): string {
  return modules.get(id)?.id ?? id;
}

export function extensionEnabled(id: string): boolean {
  const manifest = modules.get(id);
  return manifest ? isModuleEnabled(manifest) : (getModuleOverrides()[id] ?? true);
}

/** Hears any change to which modules and extensions are on: the user's choices, Labs, the account's. */
export function subscribeModuleState(listener: () => void): () => void {
  const offLabs = subscribeLabs(listener);
  const offPrefs = onSyncedPreferenceChange((key) => {
    if (key === "otter:modules" || key === "otter:extensions:disabled") listener();
  });
  return () => {
    offLabs();
    offPrefs();
  };
}

function readDisabledIds(): string {
  return EXTENSIONS.filter((e) => !extensionEnabled(e.manifest.id))
    .map((e) => e.manifest.id)
    .join("\n");
}

export function useDisabledExtensions(): ReadonlySet<string> {
  const key = useSyncExternalStore(subscribeModuleState, readDisabledIds);
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}

export function setExtensionEnabled(id: string, enabled: boolean): void {
  setModuleEnabled(extensionModuleId(id), enabled);
}

export function useEnabledExtensions(): readonly UiExtension[] {
  const disabled = useDisabledExtensions();
  return useMemo(
    () => availableExtensions().filter((e) => !e.agent && !disabled.has(e.manifest.id)),
    [disabled],
  );
}

export function agentContribution(kind: string): AgentContribution | undefined {
  return EXTENSIONS.find((e) => e.manifest.id === kind)?.agent;
}
