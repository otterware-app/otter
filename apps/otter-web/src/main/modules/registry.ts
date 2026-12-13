import { extensionState, useExtensionState } from "../extensions/registry";
import type { AppModule } from "./types";

export function availableAppModules(): readonly AppModule[] {
  return extensionState().availableModules;
}

export function settingsPaneModule(pane: string): AppModule | undefined {
  return extensionState().enabledModules.find((module) => module.settingsPane === pane);
}

export function isModuleSettingsPaneOn(pane: string): boolean {
  return settingsPaneModule(pane) !== undefined;
}

export function useAvailableAppModules(): readonly AppModule[] {
  return useExtensionState().availableModules;
}

export function useEnabledAppModules(): readonly AppModule[] {
  return useExtensionState().enabledModules;
}

export function useVisibleAppModules(): readonly AppModule[] {
  return useExtensionState().visibleModules;
}
