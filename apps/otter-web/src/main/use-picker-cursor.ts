import { useId, useState } from "react";

// Keep the highlighted item when favoriting a model or refreshing a provider
// reorders the list. An index alone could submit a different item on Enter.
export function cursorIndex(
  rows: readonly (string | null)[],
  highlighted: string | undefined,
  selected: string | null | undefined,
) {
  const at = highlighted === undefined ? -1 : rows.indexOf(highlighted);
  if (at >= 0) return at;
  const active = selected == null ? -1 : rows.indexOf(selected);
  return active >= 0 ? active : rows.findIndex((key) => key !== null);
}

export function moveCursor(rows: readonly (string | null)[], index: number, step: 1 | -1) {
  for (let i = 0; i < rows.length; i++) {
    index = (index + step + rows.length) % rows.length;
    const key = rows[index];
    if (key !== null) return key;
  }
}

export function showHighlighted(node: HTMLDivElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

export function usePickerCursor(rows: readonly (string | null)[], selected?: string | null) {
  const id = useId();
  const [key, setKey] = useState<string>();
  const index = cursorIndex(rows, key, selected);
  const optionId = (row: number) => `${id}-${row}`;
  return {
    id,
    index,
    optionId,
    activeId: index >= 0 ? optionId(index) : undefined,
    reset: () => setKey(undefined),
    hover: (row: number) => {
      const value = rows[row];
      if (value != null) setKey(value);
    },
    move: (step: 1 | -1) =>
      setKey((previous) => moveCursor(rows, cursorIndex(rows, previous, selected), step)),
  };
}
