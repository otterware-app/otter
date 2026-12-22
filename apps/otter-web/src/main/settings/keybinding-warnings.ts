import { findAppHotkeyConflicts, type Hotkey } from "@tanstack/react-hotkeys";
import { commandOf, scopeLabel } from "../keybindings/commands";
import { platform } from "../keybindings/keys";
import type { Keybinding } from "../keybindings/store";

const hotkeyOf = ({ command, key }: Keybinding) => {
  const steps = key.split(" ");
  return {
    hotkey: (steps.length > 1 ? steps : key) as Hotkey,
    scope: commandOf(command).scope,
  };
};

/** Why `rule` may not do what it says: another command's key where both can run. */
export function keybindingWarning(rules: Keybinding[], rule: Keybinding): string | null {
  const others = rules
    .filter((other) => other.command !== rule.command)
    .filter(
      (other) =>
        findAppHotkeyConflicts(
          { other: hotkeyOf(other), rule: hotkeyOf(rule) },
          { platforms: [platform] },
        ).length > 0,
    )
    .map(({ command }) => {
      const { name, scope } = commandOf(command);
      return `${name} (${scopeLabel(scope)})`;
    });
  return others.length ? `Also the shortcut for ${others.join(", ")}.` : null;
}
