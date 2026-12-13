import { useState } from "react";
import { accountingApi, type Category, type Entry, type EntryFilter } from "../../shared/api";
import { categoryLabel } from "../../shared/filters";
import { useChange } from "../actions";
import { afterCategorizing, selectedIds, type Selection } from "./selection";

export const count = (n: number, capital = false) =>
  n === 1 ? (capital ? "An entry" : "an entry") : `${n.toLocaleString()} entries`;

export function useLedgerSelection(
  workspace: string,
  filter: EntryFilter,
  rows: Entry[],
  categories: Category[],
) {
  const [selection, setSelection] = useState<Selection>(null);
  const selected = selectedIds(selection, filter, rows);
  const selectAll = (checked: boolean) =>
    setSelection(checked ? { filter, ids: new Set(rows.map((row) => row.id)) } : null);
  const toggle = (id: string) =>
    setSelection((current) => {
      const ids = selectedIds(current, filter, rows);
      if (!ids.delete(id)) ids.add(id);
      return { filter, ids };
    });
  const change = useChange(workspace);
  const categorize = async (categoryId: string | null, entry?: string) => {
    const ids = entry ? [entry] : [...selected];
    if (!ids.length) return;
    const saved = await change(
      () => accountingApi.annotate(workspace, ids, { categoryId }),
      ({ data }) =>
        data.changed === 0
          ? null
          : categoryId === null
            ? `Cleared the category of ${count(data.changed)}`
            : `${count(data.changed, true)} → ${categoryLabel(categories, categoryId)}`,
    );
    if (saved && !entry) setSelection((current) => afterCategorizing(current, selection));
  };
  return { selected, selectAll, toggle, categorize };
}
