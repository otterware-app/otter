import { getAccountEntitlements, getLab } from "@otter/client/flags";
import { isModuleEnabled } from "@otter/client/modules";
import { BROWSER_SPACE, CALENDAR_SPACE, CHATS_SPACE, workspaceSpace } from "@otter/client/places";
import { BUILTIN_MODULE_MANIFESTS, type ModuleManifest } from "@otter/contracts/modules";
import { useMemo, useSyncExternalStore } from "react";

import { AgentIcon } from "../agent/agent-icon";
import { BrowserModuleIcon } from "../browser/browser-module-icon";
import { EXTENSIONS, appPlatform, subscribeModuleState } from "../extensions/registry";
import { allWorkspaces, workspaceAsModule, type Workspace } from "../extensions/workspaces";
import { features } from "../features";
import { OtterCalendarIcon, OtterMailIcon } from "../mail/app-icons";
import type { AppModule } from "./types";

type BuiltIn = Omit<AppModule, "id" | "manifest">;

/** The modules the app draws itself; the others (Drive…) are extensions' workspaces. */
function builtIn(id: string): BuiltIn | undefined {
  switch (id) {
    case "mail":
      return { mode: "mail", Icon: OtterMailIcon, settingsPane: "mail" };
    case "calendar":
      return {
        mode: "calendar",
        space: CALENDAR_SPACE,
        Icon: OtterCalendarIcon,
        settingsPane: "calendar",
      };
    case "browser":
      return {
        mode: "browser",
        space: BROWSER_SPACE,
        Icon: BrowserModuleIcon,
        available: () => features.browser,
        settingsPane: "browser",
      };
    case "agents":
      return { mode: "agent", space: CHATS_SPACE, Icon: AgentIcon, settingsPane: "agents" };
    default:
      return undefined;
  }
}

const BUILTIN_MANIFESTS: ReadonlyMap<string, ModuleManifest> = new Map(
  BUILTIN_MODULE_MANIFESTS.map((m) => [m.id, m]),
);

function workspaceModule(workspace: Workspace): AppModule {
  const Settings = EXTENSIONS.find((e) => e.manifest.id === workspace.extensionId)?.Settings;
  return {
    id: workspace.id,
    manifest: BUILTIN_MANIFESTS.get(workspace.id) ?? workspaceAsModule(workspace),
    mode: `workspace:${workspace.id}`,
    space: workspaceSpace(workspace.id),
    Icon: workspace.Icon,
    settingsPane: Settings ? workspace.id : undefined,
    Settings,
    workspace,
  };
}

let all: readonly AppModule[] | null = null;

/** Every module, built-in ones in their order, then the extensions' workspaces. */
function allAppModules(): readonly AppModule[] {
  if (all) return all;
  const workspaces = allWorkspaces().map(workspaceModule);
  const builtins = BUILTIN_MODULE_MANIFESTS.flatMap((manifest): AppModule[] => {
    const own = builtIn(manifest.id);
    return own
      ? [{ id: manifest.id, manifest, ...own }]
      : workspaces.filter((w) => w.id === manifest.id);
  });
  all = [...builtins, ...workspaces.filter((w) => !BUILTIN_MANIFESTS.has(w.id))];
  return all;
}

function isUnlocked({ lab, entitlement }: ModuleManifest): boolean {
  if (entitlement !== undefined && !getAccountEntitlements().has(entitlement)) return false;
  return lab === undefined || getLab(lab) === true;
}

/** The modules this app has, unlocked for the account and Labs: what Settings → Modules lists. */
export function availableAppModules(): readonly AppModule[] {
  return allAppModules().filter(
    (m) =>
      (!m.manifest.platforms || m.manifest.platforms.includes(appPlatform())) &&
      (m.available?.() ?? true) &&
      isUnlocked(m.manifest),
  );
}

export function appModuleOf(id: string): AppModule | undefined {
  return availableAppModules().find((m) => m.id === id);
}

export function isAppModuleEnabled(id: string): boolean {
  const module = appModuleOf(id);
  return module !== undefined && isModuleEnabled(module.manifest);
}

/** The module whose Settings page `pane` is. */
export function settingsPaneModule(pane: string): AppModule | undefined {
  return availableAppModules().find((m) => m.settingsPane === pane);
}

/** Whether `pane` is the Settings page of a module that's on. */
export function isModuleSettingsPaneOn(pane: string): boolean {
  const module = settingsPaneModule(pane);
  return module !== undefined && isModuleEnabled(module.manifest);
}

/** Each available module's id, marked `+` when it's on. */
function readState(): string {
  return availableAppModules()
    .map((m) => `${isModuleEnabled(m.manifest) ? "+" : "-"}${m.id}`)
    .join("\n");
}

function useModuleState(): string {
  return useSyncExternalStore(subscribeModuleState, readState);
}

function modulesIn(state: string, enabledOnly: boolean): readonly AppModule[] {
  const ids = new Set(
    state
      .split("\n")
      .filter((entry) => entry && (!enabledOnly || entry.startsWith("+")))
      .map((entry) => entry.slice(1)),
  );
  return availableAppModules().filter((m) => ids.has(m.id));
}

export function useAvailableAppModules(): readonly AppModule[] {
  const state = useModuleState();
  return useMemo(() => modulesIn(state, false), [state]);
}

/** The modules turned on: the rail's, ⌘1–9's and ⌘K's. */
export function useEnabledAppModules(): readonly AppModule[] {
  const state = useModuleState();
  return useMemo(() => modulesIn(state, true), [state]);
}
