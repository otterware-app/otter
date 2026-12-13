import type { EntryFilter } from "../../shared/api";

export type Selection = { filter: EntryFilter; ids: ReadonlySet<string> } | null;

export function selectedIds(
  selection: Selection,
  filter: EntryFilter,
  rows: readonly { id: string }[],
) {
  const ids = new Set<string>();
  if (selection?.filter === filter)
    for (const row of rows) if (selection.ids.has(row.id)) ids.add(row.id);
  return ids;
}

export function afterCategorizing(current: Selection, submitted: Selection) {
  return current === submitted ? null : current;
}
