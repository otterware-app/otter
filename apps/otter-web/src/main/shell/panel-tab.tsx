import { useLayoutEffect, useRef, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { cn } from "@otter/ui/lib/utils";

export function PanelTab({
  id,
  title,
  tooltip = title,
  icon,
  selected,
  onSelect,
  onDoubleClick,
  onClose,
  dragging = false,
  closable = true,
  className,
}: {
  id: string;
  title: string;
  tooltip?: string;
  icon: ReactNode;
  selected: boolean;
  onSelect: () => void;
  onDoubleClick?: () => void;
  onClose: () => void;
  dragging?: boolean;
  closable?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tab = ref.current;
    const strip = tab?.closest('[role="tablist"]');
    if (!selected || !tab || !strip) return;
    // The compact picker hides the strip without changing the selected tab.
    const observer = new ResizeObserver(() => {
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    observer.observe(strip);
    return () => observer.disconnect();
  }, [selected]);
  // The pill holds the tab and, beside it rather than in it, its ×: a tab's
  // contents are one name to assistive tech, so a × inside couldn't be pressed.
  return (
    <div
      ref={ref}
      data-panel-tab-id={id}
      title={tooltip}
      onAuxClick={(e) => {
        if (e.button === 1 && closable) onClose();
      }}
      className={cn(
        "group/tab relative flex h-7 min-w-32 max-w-44 shrink touch-none cursor-pointer select-none items-center rounded-lg pr-1 text-body has-[[role=tab]:focus-visible]:ring-2 has-[[role=tab]:focus-visible]:ring-inset has-[[role=tab]:focus-visible]:ring-focus-ring",
        selected || dragging
          ? "bg-sidebar-row-active text-foreground"
          : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
        dragging &&
          "z-10 cursor-grabbing bg-canvas shadow-sm ring-1 ring-border margin:shadow-none",
        className,
      )}
    >
      <div
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        onClick={onSelect}
        onDoubleClick={onDoubleClick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-2.5 pr-1.5 outline-none"
      >
        <span className="relative flex size-3.5 shrink-0 items-center justify-center">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </div>
      {closable ? (
        <button
          type="button"
          aria-label={`Close ${title}`}
          onClick={onClose}
          className={cn(
            "flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring",
            selected ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
          )}
        >
          <XIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
