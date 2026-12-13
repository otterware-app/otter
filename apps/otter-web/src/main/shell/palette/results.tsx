import { useLayoutEffect } from "react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { MenuShortcut } from "@otter/ui/components/dropdown-menu";
import { Kbd } from "@otter/ui/components/kbd";
import { cn } from "@otter/ui/lib/utils";
import type { usePickerCursor } from "../../use-picker-cursor";
import type { Page, PaletteItem } from "./groups";
import type { paletteRows } from "./navigation";

export function PaletteResults({
  rows,
  cursor,
  searching,
  execute,
}: {
  rows: ReturnType<typeof paletteRows>;
  cursor: ReturnType<typeof usePickerCursor>;
  searching: boolean;
  execute: (item: PaletteItem) => void;
}) {
  const activeId = cursor.activeId;
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  return (
    <div
      id={cursor.id}
      role="listbox"
      aria-label="Commands and results"
      aria-busy={searching}
      className="min-h-0 flex-1 scroll-py-1.5 overflow-y-auto border-t border-border/50 p-1.5"
    >
      {rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-muted-foreground">
          {searching ? "Searching…" : "No matching commands or mail."}
        </div>
      ) : (
        rows.map((group) => (
          <div key={group.id} className="[&+&]:mt-1.5" role="group" aria-label={group.label}>
            <div className="px-2.5 pt-2 pb-1 text-body text-muted-foreground">{group.label}</div>

            {group.items.map(({ key, index, item }) => {
              const active = index === cursor.index;
              return (
                <div
                  key={key}
                  id={cursor.optionId(index)}
                  role="option"
                  aria-selected={active}
                  data-index={index}
                  onMouseMove={() => cursor.hover(index)}
                  onClick={() => execute(item)}
                  className={cn(
                    "flex min-h-8 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none [&_svg:not([class*='text-'])]:text-muted-foreground",
                    active && "bg-foreground/[0.07] text-foreground",
                  )}
                >
                  {item.icon}
                  {item.description ? (
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm text-foreground">{item.title}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {item.description}
                      </span>
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                      {item.title}
                    </span>
                  )}
                  {item.checked ? (
                    <CheckIcon className="size-3.5 shrink-0 text-foreground" />
                  ) : null}
                  {item.trailing ? (
                    <span className="min-w-12 shrink-0 text-right text-xs tabular-nums text-faint-foreground">
                      {item.trailing}
                    </span>
                  ) : null}
                  {item.shortcut ? (
                    <MenuShortcut className="shrink-0 font-medium text-secondary-label">
                      {item.shortcut}
                    </MenuShortcut>
                  ) : null}
                  {item.submenu ? (
                    <ChevronRightIcon className="-me-0.5 ms-auto size-4 shrink-0 text-faint-foreground" />
                  ) : null}
                </div>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
}

export function PaletteHints({ page, submenu }: { page: Page; submenu?: Page }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-t border-border/50 px-4 py-2.5 text-body text-muted-foreground">
      <span className="flex items-center gap-1">
        <Kbd>
          <ArrowUpIcon className="size-3" />
        </Kbd>
        <Kbd>
          <ArrowDownIcon className="size-3" />
        </Kbd>
        <span className="ms-1">Navigate</span>
      </span>
      <span className="flex items-center gap-1">
        <Kbd>Enter</Kbd>
        <span className="ms-1">{submenu ? "Open" : "Select"}</span>
      </span>
      {page !== "root" ? (
        <span className="flex items-center gap-1">
          <Kbd>Backspace</Kbd>
          <span className="ms-1">Back</span>
        </span>
      ) : null}
      <span className="flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <span className="ms-1">Close</span>
      </span>
    </div>
  );
}
