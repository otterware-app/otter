import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { Kbd } from "@/ui/tooltip";
import { cn } from "@/lib/utils";
import { usePaletteGroups, type Page, type PaletteItem } from "./palette-groups";

export function CommandPalette({
  onClose,
  onNewFolder,
  onToggleSidebar,
}: {
  onClose: () => void;
  onNewFolder: () => void;
  onToggleSidebar: () => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page>("root");
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    inputRef.current?.focus();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new page is the trigger: focus the field again.
  }, [page]);

  const { groups, loadingDocuments } = usePaletteGroups(page, query, onNewFolder, onToggleSidebar);
  const flat = groups.flatMap((group) => group.items);
  const clamped = Math.min(highlight, Math.max(flat.length - 1, 0));

  const changeQuery = (text: string) => {
    setQuery(text);
    setHighlight(0);
  };

  // Keep the highlighted row in view while arrowing.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${clamped}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [clamped]);

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    if (item.submenu) {
      changeQuery("");
      setPage(item.submenu);
      return;
    }
    onClose();
    item.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setHighlight(flat.length ? (clamped + direction + flat.length) % flat.length : 0);
    } else if (event.key === "Enter") {
      event.preventDefault();
      execute(flat[clamped]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Backspace" && query === "" && page !== "root") {
      event.preventDefault();
      setHighlight(0);
      setPage("root");
    } else if (event.key === "Tab") {
      // The field keeps the focus; the arrows move through the results.
      event.preventDefault();
    }
  };

  let index = -1;
  return createPortal(
    <div className="fixed inset-0 z-[100]" role="presentation">
      {/* Backdrop: clear, like Linear's; a click outside closes. */}
      <div className="absolute inset-0" onPointerDown={onClose} aria-hidden />
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center px-4 pt-[10vh]">
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          className="pointer-events-auto relative flex max-h-105 w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-foreground/10 bg-popover text-foreground shadow-[0_24px_64px_-24px_rgb(0_0_0/45%)] animate-[dialog-pop-in_160ms_cubic-bezier(0.32,0.72,0,1)] dark:shadow-[0_24px_64px_-24px_rgb(0_0_0/80%)]"
        >
          <div className="relative flex h-12 shrink-0 items-center gap-2.5 px-4">
            <SearchIcon className="size-4 shrink-0 text-icon-muted" aria-hidden />
            <input
              ref={inputRef}
              autoCorrect="off"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                page === "appearance" ? "Change appearance…" : "Search documents or type a command…"
              }
              aria-label="Search documents and commands"
              role="combobox"
              aria-expanded="true"
              aria-controls="command-palette-results"
              aria-activedescendant={
                flat[clamped] ? `command-palette-option-${clamped}` : undefined
              }
              className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-placeholder"
            />
          </div>

          <div
            ref={listRef}
            id="command-palette-results"
            role="listbox"
            aria-label="Results"
            className="min-h-0 flex-1 scroll-py-1.5 overflow-y-auto border-t border-border/50 p-1.5"
          >
            {flat.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                {loadingDocuments ? "Searching…" : "No matching documents or commands."}
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.id} className="[&+&]:mt-1.5" role="group" aria-label={group.label}>
                  <div className="px-2.5 pt-2 pb-1 text-[13px] text-muted-foreground">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    index += 1;
                    const itemIndex = index;
                    const active = itemIndex === clamped;
                    return (
                      <div
                        key={item.id}
                        id={`command-palette-option-${itemIndex}`}
                        role="option"
                        aria-selected={active}
                        data-index={itemIndex}
                        onMouseMove={() => setHighlight(itemIndex)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => execute(item)}
                        className={cn(
                          "flex min-h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none [&_svg:not([class*='text-'])]:text-muted-foreground",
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
                          <span className="min-w-12 shrink-0 text-right text-xs text-muted-foreground/70 tabular-nums">
                            {item.trailing}
                          </span>
                        ) : null}
                        {item.shortcut ? (
                          <kbd className="ms-auto shrink-0 font-sans text-xs font-medium tracking-widest text-muted-foreground">
                            {item.shortcut}
                          </kbd>
                        ) : null}
                        {item.submenu ? (
                          <ChevronRightIcon className="ms-auto -me-0.5 size-4 shrink-0 text-muted-foreground/70" />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="flex shrink-0 items-center gap-3 border-t border-border/50 px-4 py-2.5 text-[13px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <Kbd>
                <ArrowUpIcon />
              </Kbd>
              <Kbd>
                <ArrowDownIcon />
              </Kbd>
              <span className="ms-1">Navigate</span>
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Enter</Kbd>
              <span className="ms-1">{flat[clamped]?.submenu ? "Open" : "Select"}</span>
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
        </div>
      </div>
    </div>,
    document.body,
  );
}
