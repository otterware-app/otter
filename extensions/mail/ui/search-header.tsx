import { useEffect, type ReactNode, type RefObject } from "react";
import { ArrowLeftIcon, SearchIcon, XIcon } from "lucide-react";
import type { MailAccount } from "../client/types.ts";
import { getAccountDisplayName } from "@otter/client/account-style";
import { rememberSearch } from "../client/gmail-query.ts";
import { isTypingTarget } from "@otter/otter-web/extension-kit/keybindings/targets";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { useHandlers } from "@otter/client/use-latest";
import { useMailSearchProfile } from "../client/search-profile.ts";
import { FilterChips } from "./search/filter-chips";
import { searchKey } from "./search/keyboard";
export { SearchEmptyState } from "./search/empty-state";

export function SearchHeader({
  headerLeading,
  headerTrailing,
  query,
  onQueryChange,
  onCommit,
  onExit,
  onArrowDown,
  accounts,
  scope,
  onScope,
  estimate,
  localCount,
  remotePending,
  offline,
  failed,
  focusRef,
  messageOpen,
}: {
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  query: string;
  onQueryChange: (q: string) => void;
  onCommit: (q: string) => void;
  onExit: () => void;
  onArrowDown?: () => void;
  accounts: MailAccount[];
  scope: string[];
  onScope: (accountIds: string[]) => void;
  estimate: number | null;
  localCount: number;
  remotePending: boolean;
  offline: boolean;
  failed: string[];
  focusRef: RefObject<HTMLInputElement | null>;
  messageOpen: boolean;
}) {
  const profile = useMailSearchProfile();
  const failedNames = accounts
    .filter(({ id }) => failed.includes(id) && scope.includes(id))
    .map(getAccountDisplayName);
  const { clear, escape } = useHandlers({
    clear() {
      onQueryChange("");
      focusRef.current?.focus();
    },
    escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || messageOpen || isTypingTarget(event)) return;
      const action = searchKey(event, query);
      if (!action) return;
      event.preventDefault();
      if (action === "clear") clear();
      else onExit();
    },
  });
  useEffect(() => {
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [escape]);
  return (
    <div className="relative shrink-0">
      <div className="drag-region flex h-(--workspace-topbar-height) items-center gap-workspace px-3">
        {headerLeading}
        <HintTooltip label="Back to mail" hint="Esc">
          <IconButton label="Back to mail" onClick={onExit} className="no-drag shrink-0">
            <ArrowLeftIcon className="size-4" />
          </IconButton>
        </HintTooltip>
        <div className="no-drag relative flex h-8 min-w-0 flex-1 items-center gap-2 rounded-pill bg-accent-surface px-3 transition-colors focus-within:bg-secondary">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            ref={focusRef}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(event) => {
              const action = searchKey(event.nativeEvent, query);
              if (!action) return;
              event.preventDefault();
              event.stopPropagation();
              switch (action) {
                case "results":
                  focusRef.current?.blur();
                  onArrowDown?.();
                  break;
                case "commit": {
                  const text = query.trim();
                  rememberSearch(text, profile?.userId);
                  onCommit(text);
                  focusRef.current?.blur();
                  break;
                }
                case "clear":
                  clear();
                  break;
                case "exit":
                  onExit();
                  break;
              }
            }}
            placeholder="Search all mail"
            aria-label="Search all mail"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={clear}
              className="shrink-0 text-faint-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
        {headerTrailing}
      </div>

      <FilterChips
        key={JSON.stringify([profile?.scopeKey, scope])}
        query={query}
        accounts={accounts}
        scope={scope}
        onScope={onScope}
        onChange={onQueryChange}
      />
      {query.trim() ? (
        <div className="flex h-6 items-center gap-2 px-4 text-xs text-muted-foreground">
          {offline ? (
            <span className="text-warning">Offline · showing matches on this device</span>
          ) : remotePending && localCount > 0 ? (
            <span>Showing {localCount} cached · checking server…</span>
          ) : remotePending ? (
            <span>Searching…</span>
          ) : estimate !== null ? (
            <span>
              {estimate === 0
                ? "No results"
                : `About ${estimate.toLocaleString()} result${estimate === 1 ? "" : "s"}`}
            </span>
          ) : null}
          {!offline && !remotePending && failedNames.length > 0 ? (
            <span className="min-w-0 truncate text-warning">
              Couldn't search {failedNames.join(", ")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
