import type { MessageDay } from "../client/rows.ts";
import type { ReactNode } from "react";
import {
  ChevronDownIcon,
  ArrowUpRightIcon,
  FlagIcon,
  ListFilterIcon,
  SearchIcon,
  StarIcon,
  XIcon,
  PaperclipIcon,
} from "lucide-react";
import { SearchHeader } from "./search-header";
import type { MailAccount } from "../client/types.ts";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { IconButton } from "@otter/ui/components/button";
import { chipVariants } from "@otter/ui/components/chip";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import type { ListLabels, SearchMode, useListMessages } from "./use-list-messages";

function UnreadFilterIcon({ on, className }: { on: boolean; className?: string }) {
  return on ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path
        fillRule="evenodd"
        d="M12 1a11 11 0 1 1 0 22 11 11 0 0 1 0-22ZM7.5 8a1 1 0 0 0 0 2h9a1 1 0 0 0 0-2h-9Zm2 3.5a1 1 0 0 0 0 2h5a1 1 0 0 0 0-2h-5ZM11 15a1 1 0 0 0 0 2h2a1 1 0 0 0 0-2h-2Z"
      />
    </svg>
  ) : (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
      className={className}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M7.5 9h9M9.5 12.5h5M11 16h2" />
    </svg>
  );
}

function formatMailboxSummary(total: number, unread: number): string {
  const messages = `${total.toLocaleString()} message${total === 1 ? "" : "s"}`;
  return unread > 0 ? `${messages} · ${unread.toLocaleString()} unread` : messages;
}

type HeaderProps = {
  labels: ListLabels;
  filter: ReturnType<typeof useListMessages>["filter"];
  searchStatus: ReturnType<typeof useListMessages>["searchStatus"];
  search?: SearchMode;
  accounts: MailAccount[];
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  onGlobalSearch?: (q?: string) => void;
  empty: boolean;
  focusFirstVisible: () => void;
};

export function ListHeader({
  labels,
  filter,
  searchStatus,
  search,
  accounts,
  headerLeading,
  headerTrailing,
  onGlobalSearch,
  empty,
  focusFirstVisible,
}: HeaderProps) {
  const { listName, mailboxTotal, mailboxUnread, listCapabilities } = labels;
  const {
    filterOpen,
    filterText,
    setFilterText,
    filterStarred,
    setFilterStarred,
    filterAttachments,
    setFilterAttachments,
    filterInputRef,
    setMailboxMode,
    unreadOnly,
    trimmedFilterText,
    viewFiltering,
    openViewFilter,
    closeViewFilter,
  } = filter;
  const { firstSearchPage, localResultCount, remotePending, searchFailed, setCommittedQuery } =
    searchStatus;
  return (
    <>
      {search ? (
        <SearchHeader
          query={search.query}
          onQueryChange={search.onQueryChange}
          onCommit={(q) => {
            setCommittedQuery(q);
            search.onCommit(q);
          }}
          onExit={search.onExit}
          onArrowDown={focusFirstVisible}
          accounts={accounts}
          scope={search.accountIds}
          onScope={search.onScope}
          estimate={firstSearchPage ? firstSearchPage.estimate : null}
          localCount={localResultCount}
          remotePending={remotePending}
          offline={Boolean(firstSearchPage?.offline)}
          failed={searchFailed}
          focusRef={search.focusRef}
          messageOpen={search.messageOpen}
          headerLeading={headerLeading}
          headerTrailing={headerTrailing}
        />
      ) : null}
      {/* Header */}
      <div
        className={cn(
          "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-4",
          search && "hidden",
        )}
      >
        {headerLeading}
        <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {/* Where you are (the sidebar may be hidden), then how much. */}
          {listName ? (
            <span className="me-2 text-md font-semibold text-foreground font-reading margin:font-medium">
              {listName}
            </span>
          ) : null}
          {formatMailboxSummary(mailboxTotal, mailboxUnread)}
        </div>
        <div className="toolbar-group">
          <HintTooltip
            label={filterOpen ? "Hide filter" : `Filter ${listName || "this list"}`}
            hint={<ShortcutText command="list.filter" />}
          >
            <IconButton
              label={filterOpen ? "Hide filter" : `Filter ${listName || "this list"}`}
              aria-pressed={filterOpen || viewFiltering}
              onClick={() => (filterOpen ? closeViewFilter() : openViewFilter())}
            >
              <ListFilterIcon
                className={cn("size-4", (filterOpen || viewFiltering) && "text-primary")}
              />
            </IconButton>
          </HintTooltip>
          <HintTooltip label={unreadOnly ? "Show all messages" : "Show unread only"}>
            <IconButton
              label={unreadOnly ? "Show all messages" : "Show unread only"}
              aria-pressed={unreadOnly}
              onClick={() => setMailboxMode(unreadOnly ? "all" : "unread")}
            >
              <UnreadFilterIcon
                on={unreadOnly}
                className={cn("size-4", unreadOnly && "text-primary")}
              />
            </IconButton>
          </HintTooltip>
        </div>
        {headerTrailing}
      </div>

      {/* Slim in-place view filter bar — 100% local, never leaves the current view. */}
      {!search && filterOpen ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border/50 px-3 pb-2.5 pt-1">
          <div className="flex h-8 items-center gap-2 rounded-pill bg-accent-surface px-3 transition-colors focus-within:bg-secondary">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={filterInputRef}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              autoComplete="off"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  filterInputRef.current?.blur();
                  focusFirstVisible();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if ((e.metaKey || e.ctrlKey) && trimmedFilterText) {
                    onGlobalSearch?.(trimmedFilterText);
                  } else if (trimmedFilterText && empty) {
                    onGlobalSearch?.(trimmedFilterText);
                  } else {
                    filterInputRef.current?.blur();
                    focusFirstVisible();
                  }
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (filterText || filterStarred || filterAttachments) {
                    setFilterText("");
                    setFilterStarred(false);
                    setFilterAttachments(false);
                  } else {
                    closeViewFilter();
                  }
                }
              }}
              placeholder={`Filter ${listName || "this list"}…`}
              aria-label={`Filter ${listName || "this list"}`}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
            />
            {filterText ? (
              <button
                type="button"
                aria-label="Clear filter text"
                onClick={() => {
                  setFilterText("");
                  filterInputRef.current?.focus();
                }}
                className="shrink-0 text-faint-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Close filter"
                onClick={closeViewFilter}
                className="shrink-0 text-faint-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMailboxMode(unreadOnly ? "all" : "unread")}
              className={cn(
                chipVariants({ size: "sm", variant: unreadOnly ? "active" : "outline" }),
                "cursor-pointer",
                !unreadOnly && "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              Unread
            </button>
            <button
              type="button"
              onClick={() => setFilterStarred((v) => !v)}
              className={cn(
                chipVariants({ size: "sm", variant: filterStarred ? "active" : "outline" }),
                "cursor-pointer",
                !filterStarred &&
                  "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              {listCapabilities.stars ? (
                <StarIcon className="size-3" />
              ) : (
                <FlagIcon className="size-3" />
              )}
              {listCapabilities.stars ? "Starred" : "Flagged"}
            </button>
            <button
              type="button"
              onClick={() => setFilterAttachments((v) => !v)}
              className={cn(
                chipVariants({ size: "sm", variant: filterAttachments ? "active" : "outline" }),
                "cursor-pointer",
                !filterAttachments &&
                  "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              <PaperclipIcon className="size-3" />
              Attachments
            </button>
          </div>
          {trimmedFilterText && onGlobalSearch ? (
            <button
              type="button"
              onClick={() => onGlobalSearch(trimmedFilterText)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg bg-accent-surface/50 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent-surface hover:text-foreground"
            >
              <ArrowUpRightIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Search all mail for{" "}
                <span className="font-medium text-foreground">“{trimmedFilterText}”</span>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
const DAY_HEADER_FORMAT_SAME_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const DAY_HEADER_FORMAT_OTHER_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function MessageDayHeader({
  group,
  collapsed,
  onToggle,
}: {
  group: MessageDay;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayMs = today.getTime();
  const yesterdayMs = new Date(today).setDate(today.getDate() - 1);
  const date = new Date(group.day);
  const label =
    group.day === todayMs
      ? "Today"
      : group.day === yesterdayMs
        ? "Yesterday"
        : date.getFullYear() === today.getFullYear()
          ? DAY_HEADER_FORMAT_SAME_YEAR.format(date)
          : DAY_HEADER_FORMAT_OTHER_YEAR.format(date);
  const unread = group.messages.filter((message) => message.threadUnread ?? message.unread).length;
  return (
    <section data-message-day={group.day}>
      {/* Linear's group heading: text only, so it doesn't read as another
          card among unread mail; opaque below so rows scroll under. */}
      <h3 className="sticky top-0 z-10 bg-canvas p-1">
        <button
          type="button"
          data-message-day-header=""
          aria-label={`${label}, ${group.messages.length} conversation${group.messages.length === 1 ? "" : "s"}${unread > 0 ? `, ${unread} unread` : ""}`}
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="group/day flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground group-hover/day:text-foreground",
              collapsed && "-rotate-90",
            )}
          />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{label}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground group-hover/day:text-foreground">
            {group.messages.length}
            {unread > 0 ? ` · ${unread} unread` : null}
          </span>
        </button>
      </h3>
    </section>
  );
}
