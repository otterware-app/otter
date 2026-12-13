import type { SettingsTarget } from "@otter/contracts/shell";
export type { SettingsTarget };

let pendingTarget: SettingsTarget | null = null;

export function setSettingsTarget(target: SettingsTarget): void {
  pendingTarget = target;
}

export function takeSettingsTarget(): SettingsTarget | null {
  const target = pendingTarget;
  pendingTarget = null;
  return target;
}
