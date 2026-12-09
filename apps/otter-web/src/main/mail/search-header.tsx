import { useLatest } from "@otter/client/use-latest";

import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import {
  ArrowLeftIcon,
  CalendarIcon,
  ClockIcon,
  FolderIcon,
  MailIcon,
  PaperclipIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import type { MailAccount } from "@otter/client/mail/types";
import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { useMessages, useSuggestContacts } from "@otter/client/mail/hooks";
import {
  TIME_PRESETS,
  clearDates,
  forgetSearch,
  getOperator,
  hasToken,
  recentSearches,
  rememberSearch,
  setOperator,
  timeLabel,
  toggleToken,
} from "@otter/client/mail/gmail-query";
import { isTypingTarget } from "./keyboard";
import { SenderAvatar } from "./sender-avatar";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { chipVariants } from "@otter/ui/components/chip";

const FIELD =
  "h-7.5 w-full min-w-0 rounded-lg border border-input bg-canvas px-2.5 text-sm text-foreground shadow-xs/5 outline-none placeholder:text-placeholder focus-visible:border-focus-ring focus-visible:ring-[3px] focus-visible:ring-focus-ring/24 dark:bg-input/32 margin:shadow-none";

const FOLDER_FILTERS = [
  { label: "Inbox", token: "in:inbox" },
  { label: "Sent", token: "in:sent" },
  { label: "Drafts", token: "in:drafts" },
  { label: "Spam & Trash", token: "in:anywhere" },
] as const;

function chipClass(active: boolean) {
  return cn(
    chipVariants({ size: "sm", variant: active ? "active" : "outline" }),
    "cursor-pointer",
    !active && "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
  );
}

function ActivePill({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      className={cn(chipClass(true), "max-w-44 gap-1 pe-1.5")}
      aria-label={`Remove ${label} filter`}
    >
      <span className="min-w-0 truncate">{label}</span>
      <XIcon className="size-3 shrink-0 opacity-75" />
    </button>
  );
}

function PersonChip({
  label,
  operator,
  query,
  onChange,
}: {
  label: string;
  operator: "from" | "to";
  query: string;
  onChange: (q: string) => void;
}) {
  const current = getOperator(query, operator);
  const [value, setValue] = useState(current ?? "");
  const contacts = useSuggestContacts(value, value.trim().length > 1);
  return (
    <DropdownMenu onOpenChange={(open) => open && setValue(current ?? "")}>
      <DropdownMenuTrigger className={cn(chipClass(current !== null), "max-w-44")}>
        <span className="min-w-0 truncate">{current ? `${label}: ${current}` : label}</span>
        <span aria-hidden className="shrink-0 text-faint-foreground">
          ▾
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64 p-2">
        <input
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          autoFocus
          className={FIELD}
          placeholder={operator === "from" ? "Sender name or email" : "Recipient name or email"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") e.stopPropagation();
            if (e.key === "Enter") onChange(setOperator(query, operator, value));
          }}
        />
        {(contacts.data ?? []).slice(0, 5).map((c) => (
          <DropdownMenuItem
            key={c.email}
            onClick={() => onChange(setOperator(query, operator, c.email))}
          >
            <span className="min-w-0 truncate">
              {c.name ? `${c.name} · ` : ""}
              <span className="text-muted-foreground">{c.email}</span>
            </span>
          </DropdownMenuItem>
        ))}
        {current ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange(setOperator(query, operator, null))}>
              Clear {label.toLowerCase()}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ScopeChip({
  accounts,
  scope,
  onScope,
}: {
  accounts: MailAccount[];
  scope: string[];
  onScope: (accountIds: string[]) => void;
}) {
  if (accounts.length < 2) return null;
  const all = scope.length === accounts.length;
  const matched = !all ? accounts.find((a) => a.id === scope[0]) : undefined;
  const label = all
    ? "All accounts"
    : matched
      ? getAccountDisplayName(matched)
      : (scope[0] ?? "Account");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(chipClass(!all), "max-w-40")}>
        <span className="min-w-0 truncate">{label}</span>
        <span aria-hidden className="shrink-0 text-faint-foreground">
          ▾
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => onScope(accounts.map((a) => a.id))}>
          All accounts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {accounts.map((a) => (
          <DropdownMenuItem key={a.id} onClick={() => onScope([a.id])}>
            {a.email}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FilterMenu({
  query,
  sortsImportant,
  usesStars,
  onChange,
}: {
  query: string;
  sortsImportant: boolean;
  usesStars: boolean;
  onChange: (q: string) => void;
}) {
  const [toValue, setToValue] = useState("");
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  const toContacts = useSuggestContacts(toValue, toValue.trim().length > 1);

  const applyCustomDates = () => {
    let q = clearDates(query);
    if (after) q = setOperator(q, "after", after.replace(/-/g, "/"));
    if (before) q = setOperator(q, "before", before.replace(/-/g, "/"));
    onChange(q);
  };

  const setFolder = (token: string | null) => {
    let next = setOperator(query, "in", null);
    if (token) next = `${next} ${token}`.trim();
    onChange(next);
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) setToValue(getOperator(query, "to") ?? "");
      }}
    >
      <DropdownMenuTrigger className={chipClass(false)}>
        <PlusIcon className="size-3" />
        Filter
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        <DropdownMenuCheckboxItem
          checked={hasToken(query, "has:attachment")}
          onCheckedChange={() => onChange(toggleToken(query, "has:attachment"))}
        >
          Attachments
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={hasToken(query, "is:unread")}
          onCheckedChange={() => onChange(toggleToken(query, "is:unread"))}
        >
          Unread
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={hasToken(query, "is:starred")}
          onCheckedChange={() => onChange(toggleToken(query, "is:starred"))}
        >
          {usesStars ? "Starred" : "Flagged"}
        </DropdownMenuCheckboxItem>
        {sortsImportant ? (
          <DropdownMenuCheckboxItem
            checked={hasToken(query, "is:important")}
            onCheckedChange={() => onChange(toggleToken(query, "is:important"))}
          >
            Important
          </DropdownMenuCheckboxItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuSub label="To" icon={<UserIcon className="size-3.5 text-muted-foreground" />}>
          <div className="w-60 p-1.5">
            <input
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className={FIELD}
              placeholder="Recipient name or email"
              value={toValue}
              onChange={(e) => setToValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") e.stopPropagation();
                if (e.key === "Enter") onChange(setOperator(query, "to", toValue));
              }}
            />
            {(toContacts.data ?? []).slice(0, 5).map((c) => (
              <DropdownMenuItem
                key={c.email}
                onClick={() => onChange(setOperator(query, "to", c.email))}
              >
                <span className="min-w-0 truncate">
                  {c.name ? `${c.name} · ` : ""}
                  <span className="text-muted-foreground">{c.email}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        </DropdownMenuSub>
        <DropdownMenuSub
          label="Date"
          icon={<CalendarIcon className="size-3.5 text-muted-foreground" />}
        >
          <DropdownMenuItem onClick={() => onChange(clearDates(query))}>Any time</DropdownMenuItem>
          {TIME_PRESETS.map((p) => (
            <DropdownMenuItem
              key={p.value}
              onClick={() => onChange(`${clearDates(query)} ${p.value}`.trim())}
            >
              {p.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <div
            className="flex w-52 flex-col gap-1.5 p-2"
            onKeyDown={(e) => {
              if (e.key !== "Escape") e.stopPropagation();
            }}
          >
            <span className="text-xs text-muted-foreground">Custom range</span>
            <input
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              type="date"
              className={FIELD}
              value={after}
              onChange={(e) => setAfter(e.target.value)}
              aria-label="After"
            />
            <input
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              type="date"
              className={FIELD}
              value={before}
              onChange={(e) => setBefore(e.target.value)}
              aria-label="Before"
            />
            <Button
              size="xs"
              variant="outline"
              disabled={!after && !before}
              onClick={applyCustomDates}
            >
              Apply
            </Button>
          </div>
        </DropdownMenuSub>
        <DropdownMenuSub
          label="Where"
          icon={<FolderIcon className="size-3.5 text-muted-foreground" />}
        >
          <DropdownMenuItem onClick={() => setFolder(null)}>All mail</DropdownMenuItem>
          {FOLDER_FILTERS.map((f) => (
            <DropdownMenuItem key={f.token} onClick={() => setFolder(f.token)}>
              {f.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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
  const queryRef = useLatest(query);
  const onQueryChangeRef = useLatest(onQueryChange);
  const onExitRef = useLatest(onExit);
  const messageOpenRef = useLatest(messageOpen);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTypingTarget(e)) return;
      if (messageOpenRef.current) return;
      if (document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      if (queryRef.current.trim()) {
        onQueryChangeRef.current("");
        focusRef.current?.focus();
      } else {
        onExitRef.current();
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [queryRef, onQueryChangeRef, onExitRef, messageOpenRef, focusRef]);

  const scopedAccounts = accounts.filter((a) => scope.includes(a.id));
  const sortsImportant = scopedAccounts.some((a) => capabilitiesOf(a).categories);
  const usesStars =
    scopedAccounts.length === 0 || scopedAccounts.some((a) => capabilitiesOf(a).stars);

  const trimmed = query.trim();
  const toFilter = getOperator(query, "to");
  const dateFilter = timeLabel(query);
  const inFilter = getOperator(query, "in");
  const hasAttachment = hasToken(query, "has:attachment");
  const isUnread = hasToken(query, "is:unread");
  const isStarred = hasToken(query, "is:starred");
  const isImportant = hasToken(query, "is:important");

  const applyFilter = (next: string) => {
    onQueryChange(next);
    if (next.trim()) rememberSearch(next.trim());
  };

  return (
    <div className="relative shrink-0">
      <div className="drag-region flex h-(--workspace-topbar-height) items-center gap-1.5 px-3">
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
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                focusRef.current?.blur();
                onArrowDown?.();
              } else if (e.key === "Enter") {
                e.preventDefault();
                const text = query.trim();
                if (text) {
                  rememberSearch(text);
                  onCommit(text);
                  focusRef.current?.blur();
                }
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (query.trim()) onQueryChange("");
                else onExit();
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
              onClick={() => {
                onQueryChange("");
                focusRef.current?.focus();
              }}
              className="shrink-0 text-faint-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
        {headerTrailing}
      </div>

      {/* Single-line filter row at rest; active extra filters appear as removable pills. */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5 pt-2">
        <ScopeChip accounts={accounts} scope={scope} onScope={onScope} />
        <PersonChip label="From" operator="from" query={query} onChange={applyFilter} />
        {hasAttachment ? (
          <ActivePill
            label="Attachments"
            onRemove={() => onQueryChange(toggleToken(query, "has:attachment"))}
          />
        ) : null}
        {isUnread ? (
          <ActivePill
            label="Unread"
            onRemove={() => onQueryChange(toggleToken(query, "is:unread"))}
          />
        ) : null}
        {isStarred ? (
          <ActivePill
            label={usesStars ? "Starred" : "Flagged"}
            onRemove={() => onQueryChange(toggleToken(query, "is:starred"))}
          />
        ) : null}
        {isImportant ? (
          <ActivePill
            label="Important"
            onRemove={() => onQueryChange(toggleToken(query, "is:important"))}
          />
        ) : null}
        {toFilter ? (
          <ActivePill
            label={`To: ${toFilter}`}
            onRemove={() => onQueryChange(setOperator(query, "to", null))}
          />
        ) : null}
        {dateFilter ? (
          <ActivePill label={dateFilter} onRemove={() => onQueryChange(clearDates(query))} />
        ) : null}
        {inFilter ? (
          <ActivePill
            label={inFilter === "anywhere" ? "Spam & Trash" : `In: ${inFilter}`}
            onRemove={() => onQueryChange(setOperator(query, "in", null))}
          />
        ) : null}
        <FilterMenu
          query={query}
          sortsImportant={sortsImportant}
          usesStars={usesStars}
          onChange={applyFilter}
        />
      </div>

      {trimmed ? (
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
          {!offline && !remotePending && failed.length > 0 ? (
            <span className="min-w-0 truncate text-warning">
              Couldn't search{" "}
              {failed
                .map((id) => {
                  const account = accounts.find((a) => a.id === id);
                  return account ? getAccountDisplayName(account) : id;
                })
                .join(", ")}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SearchEmptyState({
  accounts,
  scope,
  onPickQuery,
}: {
  accounts: MailAccount[];
  scope: string[];
  onPickQuery: (q: string) => void;
}) {
  const [recent, setRecent] = useState<string[]>(() => recentSearches().slice(0, 6));

  const primaryAccountId = scope[0] ?? accounts[0]?.id ?? null;
  const primaryAccount = accounts.find((a) => a.id === primaryAccountId);
  const inbox = useMessages(primaryAccountId, "INBOX");
  const usesStars =
    accounts.length === 0 || accounts.some((a) => scope.includes(a.id) && capabilitiesOf(a).stars);

  const people = useMemo(() => {
    const own = new Set(
      accounts.flatMap((a) => [a.email, ...(a.sendAs ?? [])].map((e) => e.toLowerCase())),
    );
    const counts = new Map<string, { email: string; name: string; count: number }>();
    const threads = (inbox.data?.pages ?? []).flatMap((p) => p.messages).slice(0, 150);
    for (const thread of threads) {
      for (const sender of thread.threadSenders ?? [
        { name: thread.fromName, email: thread.fromEmail },
      ]) {
        const email = sender.email?.toLowerCase();
        if (!email || own.has(email)) continue;
        const prev = counts.get(email);
        if (prev) prev.count += 1;
        else counts.set(email, { email, name: sender.name || sender.email, count: 1 });
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 6);
  }, [inbox.data, accounts]);

  const quickFilters = [
    { label: "Unread", token: "is:unread", icon: <MailIcon className="size-3.5" /> },
    {
      label: usesStars ? "Starred" : "Flagged",
      token: "is:starred",
      icon: <StarIcon className="size-3.5" />,
    },
    {
      label: "Attachments",
      token: "has:attachment",
      icon: <PaperclipIcon className="size-3.5" />,
    },
    { label: "Last 7 days", token: "newer_than:7d", icon: <ClockIcon className="size-3.5" /> },
  ];

  return (
    <div className="flex flex-col gap-5 px-4 py-4">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted-foreground">Quick filters</span>
        <div className="flex flex-wrap gap-1.5">
          {quickFilters.map((f) => (
            <button
              key={f.token}
              type="button"
              onClick={() => {
                rememberSearch(f.token);
                onPickQuery(f.token);
              }}
              className={chipClass(false)}
            >
              {f.icon}
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {recent.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="pb-1 text-xs font-medium text-muted-foreground">Recent searches</span>
          {recent.map((q) => (
            <div
              key={q}
              className="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-accent-surface"
            >
              <button
                type="button"
                onClick={() => onPickQuery(q)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              >
                <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate text-foreground">{q}</span>
              </button>
              <button
                type="button"
                aria-label={`Remove "${q}" from recent searches`}
                onClick={() => {
                  forgetSearch(q);
                  setRecent(recentSearches().slice(0, 6));
                }}
                className="shrink-0 rounded-sm p-0.5 text-faint-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {people.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <span className="pb-1 text-xs font-medium text-muted-foreground">People</span>
          {people.map((p) => (
            <button
              key={p.email}
              type="button"
              onClick={() => {
                const q = `from:${p.email}`;
                rememberSearch(q);
                onPickQuery(q);
              }}
              className="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent-surface"
            >
              <SenderAvatar
                accountId={primaryAccount?.id ?? ""}
                email={p.email}
                name={p.name}
                size="sm"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-foreground">{p.name}</div>
                {p.name !== p.email ? (
                  <div className="truncate text-xs text-muted-foreground">{p.email}</div>
                ) : null}
              </div>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
