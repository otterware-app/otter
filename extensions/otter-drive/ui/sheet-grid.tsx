import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef } from "react";
import { cn } from "@otter/ui/lib/utils";

export const ROW_HEIGHT = 32;

export function useSheetRows(count: number) {
  const scroller = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react/incompatible-library -- read in render only, as TanStack documents.
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });
  const items = virtualizer.getVirtualItems();
  const before = items[0]?.start ?? 0;
  const after = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);
  return {
    scroller,
    items,
    before,
    after,
    scrollToIndex: (index: number) => virtualizer.scrollToIndex(index),
  };
}

export function SheetTabs({
  sheets,
  open,
  onChange,
}: {
  sheets: { name: string }[];
  open: number;
  onChange: (index: number) => void;
}) {
  if (sheets.length < 2) return null;
  return (
    <div className="flex shrink-0 gap-1 overflow-x-auto border-t border-border px-2 py-1.5">
      {sheets.map((s, i) => (
        <button
          key={s.name}
          type="button"
          aria-pressed={i === open}
          onClick={() => onChange(i)}
          className={cn(
            "shrink-0 rounded-pill px-2.5 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            i === open
              ? "control-pressed font-medium"
              : "text-muted-foreground hover:bg-accent-surface hover:text-foreground",
          )}
        >
          {s.name}
        </button>
      ))}
    </div>
  );
}
