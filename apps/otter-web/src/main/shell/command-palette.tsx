import { track } from "@otter/client/usage";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { SearchIcon } from "lucide-react";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import { cn } from "@otter/ui/lib/utils";
import { commandKind, paletteGroups, type Page, type PaletteItem } from "./palette/groups";
import { useMailSearchProfile } from "@otter/extension-mail/client/search-profile";
import { usePickerCursor } from "../use-picker-cursor";
import { searchOwner } from "@otter/extension-mail/ui/search/scope";
import { useCommands, type CommandActions } from "./palette/use-commands";
import { useAppearance, useThemePreview } from "./palette/appearance";
import { paletteKey, paletteRows } from "./palette/navigation";
import { PaletteResults, PaletteHints } from "./palette/results";
import { usePaletteSearch } from "./palette/use-palette-search";

type CommandPaletteProps = CommandActions & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: MailAccount[];
  onOpenMessage: (message: MessageSummary) => void;
  onSearchMail: (query: string) => void;
};

export function CommandPalette({ open, ...props }: CommandPaletteProps) {
  const profile = useMailSearchProfile();
  const owner = profile
    ? searchOwner(
        profile.scopeKey,
        props.accounts.map((account) => account.id),
      )
    : undefined;
  useEffect(() => {
    if (open) track("command_palette_opened");
  }, [open]);
  if (!open) return null;
  return (
    <OpenPalette
      key={JSON.stringify([owner, props.selectedAccountId])}
      scopeKey={owner}
      {...props}
    />
  );
}

function OpenPalette({
  onOpenChange,
  accounts,
  onOpenMessage,
  onSearchMail,
  scopeKey,
  ...commands
}: Omit<CommandPaletteProps, "open"> & { scopeKey?: string }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page>("root");
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const input = inputRef.current;
    const previous = document.activeElement;
    input?.focus();
    return () => {
      if (
        document.activeElement === input &&
        previous instanceof HTMLElement &&
        previous.isConnected
      )
        previous.focus({ preventScroll: true });
    };
  }, []);
  const root = useCommands(commands);
  const appearance = useAppearance(page);
  const text = query.trim();
  const { results, searching } = usePaletteSearch(
    page === "root" ? text : "",
    scopeKey,
    accounts,
    onOpenMessage,
  );
  const search =
    page === "root" && text
      ? {
          id: "search",
          label: "Search",
          items: [
            {
              id: "search-mail",
              icon: <SearchIcon className="size-4" />,
              title: `Search mail for “${text}”`,
              run: () => onSearchMail(text),
            },
          ],
        }
      : undefined;
  const rows = paletteRows(paletteGroups(text, appearance ?? root, search, results));
  const flat = rows.flatMap((group) => group.items);
  const selected =
    page === "theme" && !query ? flat.find(({ item }) => item.checked)?.key : undefined;
  const cursor = usePickerCursor(
    flat.map((row) => row.key),
    selected,
  );
  const active = flat[cursor.index]?.item;
  useThemePreview(page, active);

  function close() {
    onOpenChange(false);
  }
  function show(next: Page) {
    setPage(next);
    setQuery("");
    cursor.reset();
    inputRef.current?.focus();
  }
  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    if (item.submenu) return show(item.submenu);
    track("command_run", { command: commandKind(item.id) });
    close();
    item.run?.();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = paletteKey(event.nativeEvent, page, query);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    switch (action) {
      case "previous":
        return cursor.move(-1);
      case "next":
        return cursor.move(1);
      case "execute":
        return execute(active);
      case "close":
        return close();
      case "back":
        return show("root");
      case "keep-focus":
        return;
    }
  }
  const placeholder =
    page === "appearance"
      ? "Change appearance…"
      : page === "theme"
        ? "Change theme…"
        : "Search mail or type a command…";
  return createPortal(
    <div className="no-drag fixed inset-0 z-[100]" role="presentation">
      <div
        className="absolute inset-0"
        onPointerDown={(event) => {
          event.preventDefault();
          close();
        }}
        aria-hidden
      />
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center px-4 pt-[10vh]">
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Command palette"
          onMouseDown={(event) => {
            if (event.target !== inputRef.current) event.preventDefault();
          }}
          className={cn(
            "dialog-glass pointer-events-auto relative flex max-h-105 w-full max-w-xl flex-col overflow-hidden rounded-3xl border text-foreground transition-[background-color]",
            // Clearer on the theme page, so the theme shows through it.
            page === "theme" && "[--glass-opacity:70%]",
          )}
        >
          <div className="relative flex h-12 shrink-0 items-center gap-2.5 px-4">
            <SearchIcon className="size-4 shrink-0 text-icon-muted" aria-hidden />
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded
              aria-autocomplete="list"
              aria-controls={cursor.id}
              aria-activedescendant={cursor.activeId}
              autoCorrect="off"
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                cursor.reset();
                setQuery(e.target.value);
              }}
              onKeyDown={onKeyDown}
              placeholder={placeholder}
              aria-label="Search commands and mail"
              className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-placeholder"
            />
          </div>

          <PaletteResults rows={rows} cursor={cursor} searching={searching} execute={execute} />
          <PaletteHints page={page} submenu={active?.submenu} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
