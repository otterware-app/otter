import { listen } from "@otter/client/bridge";
import { useLatest } from "@otter/client/use-latest";
import {
  getHotkeyManager,
  useHotkeys,
  type Hotkey,
  type UseHotkeyDefinition,
} from "@tanstack/react-hotkeys";
import { useEffect } from "react";
import {
  baseScope,
  commandOf,
  inMainPane,
  labelMoveName,
  scopeDepth,
  type Command,
  type CommandHandlerKey,
  type CommandScope,
  type KeybindingCommand,
} from "./commands";
import { matchesKeys, platform } from "./keys";
import { getKeybindings, useKeybindingsState, type Keybinding } from "./store";
import { followPanes, isOverlayOpen, mainPaneHasKeyboard } from "./targets";

/** Return `false` when the command doesn't apply right now: the key keeps its usual action.
    `arg` is the label name for `label.move:<name>`. */
export type CommandHandler = (event: KeyboardEvent, arg?: string) => boolean | void;

const handlers = new Map<CommandHandlerKey, CommandHandler[]>();

const handlerKey = (command: KeybindingCommand): CommandHandlerKey =>
  labelMoveName(command) === null ? (command as CommandHandlerKey) : "label.move";

function isScopeActive(scope: CommandScope): boolean {
  const manager = getHotkeyManager();
  return (
    manager.isScopeActive(baseScope(scope)) &&
    manager.isScopeActive(scope) &&
    (!inMainPane(scope) || mainPaneHasKeyboard())
  );
}

/** Whether the command can run now: its scope has the keyboard, and something on screen runs it. */
export function isCommandActive(command: KeybindingCommand): boolean {
  const { scope, overOverlays } = commandOf(command);
  return (
    !!handlers.get(handlerKey(command))?.length &&
    isScopeActive(scope) &&
    (overOverlays || !isOverlayOpen())
  );
}

/** The command `key` runs now: of those that could, the innermost scope's, then the newest's. */
function winnerOf(key: string): KeybindingCommand | undefined {
  const { active } = getHotkeyManager().scopes.state;
  return getKeybindings()
    .rules.filter((rule) => rule.key === key && isCommandActive(rule.command))
    .map(({ command }) => ({ command, scope: commandOf(command).scope }))
    .toSorted(
      (a, b) =>
        scopeDepth(a.scope) - scopeDepth(b.scope) ||
        active.indexOf(a.scope) - active.indexOf(b.scope),
    )
    .at(-1)?.command;
}

/** The shortcuts that would run now. */
export const activeKeybindings = (): Keybinding[] =>
  getKeybindings().rules.filter(({ command, key }) => winnerOf(key) === command);

const IGNORE_INPUTS = { chords: "auto", always: false } as const;
const ignoreInputs = ({ typing }: Command) => (typing ? IGNORE_INPUTS[typing] : true);

function hotkeyFor({ command, key }: Keybinding): UseHotkeyDefinition {
  const definition = commandOf(command);
  const steps = key.split(" ");
  return {
    hotkey: (steps.length > 1 ? steps : key) as Hotkey,
    callback: (event) => {
      const handler = handlers.get(handlerKey(command))?.at(-1);
      if (handler?.(event, labelMoveName(command) ?? undefined) !== false) event.preventDefault();
    },
    options: {
      scope: definition.scope,
      ignoreInputs: ignoreInputs(definition),
      enabled: () => winnerOf(key) === command,
    },
  };
}

/** One key does one thing in a scope: the shortcut set last. */
const lastOfEachKey = (rules: Keybinding[]) => [
  ...new Map(rules.map((rule) => [`${commandOf(rule.command).scope} ${rule.key}`, rule])).values(),
];

export function CommandKeys() {
  const { rules } = useKeybindingsState();
  useHotkeys(lastOfEachKey(rules).map(hotkeyFor), {
    platform,
    ignoreDefaultPrevented: true,
    preventDefault: false,
    stopPropagation: false,
  });
  useEffect(followPanes, []);
  useEffect(
    () =>
      // Menu accelerators and focused browser pages don't deliver DOM keydowns.
      listen("keybindings:keydown", (params) => {
        const event = new KeyboardEvent("keydown", {
          ...(params as KeyboardEventInit),
          bubbles: true,
          cancelable: true,
        });
        (document.activeElement ?? document.body).dispatchEvent(event);
      }),
    [],
  );
  return null;
}

/** Turns a scope's commands on while mounted; null for none. */
export function useCommandScope(scope: CommandScope | null): void {
  useEffect(() => {
    if (!scope) return;
    return getHotkeyManager().activateScope(scope);
  }, [scope]);
}

export function useCommandHandlers(map: Partial<Record<CommandHandlerKey, CommandHandler>>): void {
  const ref = useLatest(map);
  const commands = (Object.keys(map) as CommandHandlerKey[]).sort().join(",");
  useEffect(() => {
    const entries = (commands ? commands.split(",") : []).map((c) => {
      const command = c as CommandHandlerKey;
      const run: CommandHandler = (event, arg) => ref.current[command]?.(event, arg);
      handlers.set(command, [...(handlers.get(command) ?? []), run]);
      return [command, run] as const;
    });
    return () => {
      for (const [command, run] of entries) {
        handlers.set(
          command,
          (handlers.get(command) ?? []).filter((handler) => handler !== run),
        );
      }
    };
  }, [commands, ref]);
}

/** For an element that runs a command itself, as a composer does Send. */
export const matchesCommand = (event: KeyboardEvent, command: KeybindingCommand): boolean =>
  getKeybindings().rules.some((rule) => rule.command === command && matchesKeys(event, rule.key));
