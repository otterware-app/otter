import { useHandlers } from "@otter/client/use-latest";
import type React from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  FULL_WIDTH_ROWS,
  useInterfaceToggle,
} from "@otter/otter-web/extension-kit/theme/interface-settings";

import { listOffsets, visibleRange, type ListEntry } from "./virtual-list";

type VirtualListInput = {
  entries: ListEntry[];
  accountId: string;
  scope: string;
  expanded: ReadonlySet<string>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  keyboardNavRef: React.RefObject<boolean>;
  selectedKey: string | null;
};

export function useVirtualList({
  entries,
  accountId,
  scope,
  expanded,
  scrollRef,
  keyboardNavRef,
  selectedKey,
}: VirtualListInput) {
  const fullWidthRows = useInterfaceToggle(FULL_WIDTH_ROWS);
  const listInnerRef = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const heightScope = String(fullWidthRows) + scope;
  const [measuredScope, setMeasuredScope] = useState(heightScope);
  if (measuredScope !== heightScope) {
    setMeasuredScope(heightScope);
    if (heights.size) setHeights(new Map());
  }
  const offsets = useMemo(
    () => listOffsets(entries, heights, fullWidthRows, expanded, accountId),
    [entries, heights, fullWidthRows, expanded, accountId],
  );
  const [range, setRange] = useState(() => visibleRange(0, 900, offsets));
  const sync = useHandlers({
    viewport() {
      const el = scrollRef.current;
      if (!el) return;
      const next = visibleRange(el.scrollTop, el.clientHeight || 900, offsets);
      setRange((prev) =>
        prev.startIdx === next.startIdx && prev.endIdx === next.endIdx ? prev : next,
      );
    },
  });

  /* oxlint-disable react/exhaustive-effect-dependencies -- Rescan when scope or geometry changes. */
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scope, scrollRef]);
  useLayoutEffect(() => {
    sync.viewport();
  }, [scope, offsets, sync]);
  /* oxlint-enable react/exhaustive-effect-dependencies */
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(sync.viewport);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRef, sync]);

  const start = Math.min(range.startIdx, entries.length);
  const end = Math.min(range.endIdx, entries.length);
  const items = useMemo(() => entries.slice(start, end), [entries, start, end]);

  // A thread's height can change again when its replies arrive.
  useLayoutEffect(() => {
    const container = listInnerRef.current;
    if (!container || entries.length <= 40) return;
    const observer = new ResizeObserver((changes) => {
      const measured = changes.flatMap(({ target, borderBoxSize }) => {
        const key = (target as HTMLElement).dataset.virtualKey;
        const height = borderBoxSize[0].blockSize;
        return key && height > 0 ? [[key, height] as const] : [];
      });
      setHeights((prev) => {
        if (measured.every(([key, h]) => prev.get(key) === h)) return prev;
        const next = new Map(prev);
        for (const [key, height] of measured) next.set(key, height);
        return next;
      });
    });
    for (const child of container.children) {
      if ((child as HTMLElement).dataset.virtualKey) observer.observe(child);
    }
    return () => observer.disconnect();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each slice replaces the set of observed rows.
  }, [items, entries.length]);

  useLayoutEffect(() => {
    if (!selectedKey || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    const el = scrollRef.current;
    if (!el || el.closest("[inert]")) return;
    const index = entries.findIndex((entry) => entry.key === selectedKey);
    if (index < 0) return;
    const row = listInnerRef.current?.children[index - start]?.querySelector("[data-message-row]");
    if (row) {
      row.scrollIntoView({ block: "nearest", behavior: "instant" });
      return;
    }
    const top = offsets[index];
    const bottom = offsets[index + 1];
    const height = el.clientHeight - (parseFloat(getComputedStyle(el).scrollPaddingBottom) || 0);
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + height) el.scrollTop = Math.max(0, bottom - height);
    sync.viewport();
  }, [selectedKey, entries, offsets, start, scrollRef, keyboardNavRef, sync]);

  return {
    items,
    listInnerRef,
    fullWidthRows,
    paddingTop: offsets[start],
    paddingBottom: Math.max(0, offsets[entries.length] - offsets[end]),
    onListScroll: sync.viewport,
    nearEnd: end >= entries.length - 12,
  };
}
