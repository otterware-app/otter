export function withOccurrenceKeys<T>(items: T[], keyOf: (item: T) => string) {
  const counts = new Map<string, number>();
  return items.map((item, index) => {
    const value = keyOf(item);
    const occurrence = counts.get(value) ?? 0;
    counts.set(value, occurrence + 1);
    return { item, index, key: `${value}:${occurrence}` };
  });
}

type ListItem = {
  accountId?: string;
  threadId: string;
  id: string;
  threadCount?: number;
  labelIds?: string[];
};

export function isDraftRow(row: ListItem) {
  return (
    row.threadCount === undefined &&
    !!row.labelIds?.includes("DRAFT") &&
    !row.labelIds.includes("TRASH") &&
    !row.labelIds.includes("SPAM")
  );
}

export function listRowId(row: ListItem) {
  return isDraftRow(row) ? "draft:" + row.id : "thread:" + (row.threadId || row.id);
}

// Offset pages can overlap as new mail arrives. Keep the first occurrence of each row.
export function uniqueListRows<T extends ListItem>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.accountId ?? ""}:${listRowId(row)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
