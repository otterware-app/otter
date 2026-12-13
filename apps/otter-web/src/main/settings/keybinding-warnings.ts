import { WHEN_VARIABLES, commandLabel, type KeybindingRule } from "../keybindings/commands";
import {
  normalizeKey,
  normalizeWhen,
  parseShortcut,
  parseWhen,
  whenIdentifiers,
} from "../keybindings/keys";

export type BindingRow = { id: string; rule: KeybindingRule; source: "Default" | "Custom" };

const KNOWN_VARIABLES = new Set<string>(WHEN_VARIABLES);

function conflictLabels(rows: BindingRow[], id: string, key: string, when: string | undefined) {
  const norm = normalizeKey(key);
  const w = normalizeWhen(when);
  return rows
    .filter((r) => r.id !== id && normalizeKey(r.rule.key) === norm)
    .filter((r) => {
      const other = normalizeWhen(r.rule.when);
      return !w || !other || w === other;
    })
    .map((r) => commandLabel(r.rule.command));
}

export function unknownVariables(when: string | undefined): string[] {
  const ast = when ? parseWhen(when) : null;
  return ast ? [...whenIdentifiers(ast)].filter((v) => !KNOWN_VARIABLES.has(v)) : [];
}

export function keybindingWarning(
  rows: BindingRow[],
  id: string,
  key: string,
  when: string | undefined,
) {
  if (!parseShortcut(key)) return "This key can't be parsed, so the binding is ignored.";
  if (when?.trim() && !parseWhen(when))
    return "This condition can't be parsed, so the binding is ignored.";
  const conflicts = conflictLabels(rows, id, key, when);
  if (conflicts.length > 0) {
    const shown = conflicts.slice(0, 3).join(", ");
    return `Conflicts with ${shown}${conflicts.length > 3 ? ", and more" : ""}. The most recent matching binding wins when both conditions can apply.`;
  }
  const unknown = unknownVariables(when);
  if (unknown.length > 0)
    return `Otter does not recognize ${unknown.join(", ")}, so it's always false.`;
  return null;
}
