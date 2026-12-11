import { type WorkspaceProps } from "@otter/otter-web/extension-kit";
import { Button, IconButton } from "@otter/ui/components/button";
import { Checkbox } from "@otter/ui/components/checkbox";
import { chipVariants } from "@otter/ui/components/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { EmptyState } from "@otter/ui/components/empty-state";
import { Input } from "@otter/ui/components/input";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  PaperclipIcon,
  SearchIcon,
  TagsIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  accountingApi,
  type Account,
  type Category,
  type Entry,
  type PendingLine,
  type Waiting,
  type Workspace,
} from "../shared/api";
import {
  NO_FILTERS,
  PERIODS,
  SORTS,
  categoryLabel,
  entryFilter,
  filtered,
  shortDay,
  type Filters,
  type Period,
} from "../shared/filters";
import { errorText, useEntries, useFeeds, useRefresh, useTabs, useWaiting } from "../shared/hooks";
import { formatMoney } from "../shared/money";
import { openDialog, useChange } from "./actions";
import { CategoryPicker } from "./category-picker";
import { Money } from "./money";
import { setFilters, useFilters } from "./place";

export const centered = "flex h-full min-h-64 items-center justify-center";

const chip = (on: boolean) =>
  cn(
    chipVariants({ size: "sm" }),
    "cursor-pointer gap-1 text-xs font-medium",
    on
      ? "border-transparent bg-foreground/[0.08] text-foreground"
      : "border-border text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
  );

function Tick({ on }: { on: boolean }) {
  return <span className="flex w-4">{on ? <CheckIcon className="size-4" /> : null}</span>;
}

function FilterBar({ categories }: { categories: Category[] }) {
  const f = useFilters();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2.5">
      <div className="relative w-64">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          size="sm"
          value={f.q}
          placeholder="Search merchants, references, notes"
          aria-label="Search entries"
          className="pl-8"
          onChange={(e) => setFilters({ q: e.target.value })}
        />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger className={chip(f.period !== "all")}>
          {PERIODS[f.period]}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          {(Object.keys(PERIODS) as Period[]).map((p) => (
            <DropdownMenuItem
              key={p}
              icon={<Tick on={f.period === p} />}
              onClick={() => setFilters({ period: p })}
            >
              {PERIODS[p]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <CategoryPicker
        categories={categories}
        value={f.category}
        none="Any category"
        onPick={(id) => setFilters({ category: id })}
      >
        <button type="button" className={chip(f.category !== null)}>
          {f.category === "none"
            ? "Uncategorized"
            : (categoryLabel(categories, f.category) ?? "Category")}
          <ChevronDownIcon />
        </button>
      </CategoryPicker>
      <button
        type="button"
        aria-pressed={f.category === "none"}
        className={chip(f.category === "none")}
        onClick={() => setFilters({ category: f.category === "none" ? null : "none" })}
      >
        Uncategorized
      </button>
      <button
        type="button"
        aria-pressed={f.direction === "in"}
        className={chip(f.direction === "in")}
        onClick={() => setFilters({ direction: f.direction === "in" ? null : "in" })}
      >
        Money in
      </button>
      <button
        type="button"
        aria-pressed={f.direction === "out"}
        className={chip(f.direction === "out")}
        onClick={() => setFilters({ direction: f.direction === "out" ? null : "out" })}
      >
        Money out
      </button>
      <button
        type="button"
        aria-pressed={f.unproven}
        className={chip(f.unproven)}
        onClick={() => setFilters({ unproven: !f.unproven })}
      >
        No proof
      </button>
      {filtered(f) ? (
        <button
          type="button"
          className="px-1.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => setFilters({ ...NO_FILTERS, sort: f.sort })}
        >
          Clear
        </button>
      ) : null}
      <span className="flex-1" />
      <DropdownMenu>
        <HintTooltip label="Sort">
          <DropdownMenuTrigger render={<IconButton label="Sort" />}>
            <ArrowUpDownIcon />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {(Object.keys(SORTS) as Filters["sort"][]).map((s) => (
            <DropdownMenuItem
              key={s}
              icon={<Tick on={f.sort === s} />}
              onClick={() => setFilters({ sort: s })}
            >
              {SORTS[s]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// Narrow (beside the browser panel), the account column goes and the rest tighten, so the
// description keeps its room.
const COLUMNS =
  "grid grid-cols-[1.75rem_4rem_minmax(0,1fr)_8rem_7rem] items-center gap-3 @min-[56rem]/ledger:grid-cols-[1.75rem_5.5rem_minmax(0,1fr)_13rem_9rem_8.5rem]";
const ACCOUNT = "hidden @min-[56rem]/ledger:block";
const ROW_HEIGHT = 44;

export function Ledger({
  workspace,
  account,
  accounts,
  categories,
  item,
  go,
}: {
  workspace: Workspace;
  account: Account | null;
  accounts: Account[];
  categories: Category[];
  item: string | null;
  go: WorkspaceProps["go"];
}) {
  const f = useFilters();
  const filter = useMemo(() => entryFilter(account?.id ?? null, f), [account?.id, f]);
  const entries = useEntries(workspace.id, filter);
  const waiting = (useWaiting(workspace.id).data ?? []).filter(
    (w) => !account || w.input.accountId === account.id,
  );
  // What a bank shows but hasn't booked: above the ledger, not in it.
  const connections = useFeeds(workspace.id).data ?? [];
  const tabs = useTabs(workspace.id).data;
  const owedBy = useMemo(() => new Map((tabs ?? []).map((t) => [t.id, t.name])), [tabs]);
  const pending =
    filtered(f) || f.tab
      ? []
      : connections
          .filter((feed) => !account || feed.accountId === account.id)
          .flatMap((feed) => feed.pending.map((line) => ({ ...line, accountId: feed.accountId })));
  const rows = useMemo(() => entries.data?.pages.flatMap((p) => p.data) ?? [], [entries.data]);
  const totals = entries.data?.pages[0]?.totals ?? [];
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";

  const scroller = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react/incompatible-library -- read in render only, as TanStack documents.
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });
  const shown = virtual.getVirtualItems();
  const lastShown = shown.at(-1)?.index ?? 0;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = entries;
  useEffect(() => {
    if (lastShown >= rows.length - 25 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [lastShown, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const picked = rows.filter((e) => selected.has(e.id));
  const toggle = (id: string) =>
    setSelected((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const categorize = (ids: string[], categoryId: string | null) =>
    void change(
      () => accountingApi.annotate(workspace.id, ids, { categoryId }),
      ({ data }) =>
        data.changed === 0
          ? null
          : categoryId === null
            ? `Cleared the category of ${count(data.changed)}`
            : `${count(data.changed, true)} → ${categoryLabel(categories, categoryId)}`,
    ).then((done) => done && setSelected(new Set()));

  const accountNames = new Map(accounts.map((a) => [a.id, a.name]));

  return (
    <div className="@container/ledger flex min-h-0 min-w-0 flex-1 flex-col">
      {picked.length ? (
        <div className="flex h-[calc(--spacing(7)+--spacing(2.5))] shrink-0 items-start gap-2 px-4">
          <span className="flex h-7 items-center text-sm font-medium text-foreground">
            {picked.length} selected
          </span>
          <CategoryPicker
            categories={categories}
            value={undefined}
            none="No category"
            onPick={(id) => categorize([...selected], id)}
          >
            <Button size="sm">
              <TagsIcon />
              Categorize
            </Button>
          </CategoryPicker>
          <Button size="sm" variant="ghost-muted" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : (
        <FilterBar categories={categories} />
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            COLUMNS,
            "sticky top-0 z-10 h-8 border-y border-border/60 bg-background px-4 text-xs text-muted-foreground",
          )}
        >
          <span>
            {writable && rows.length ? (
              <Checkbox
                aria-label="Select all shown"
                checked={picked.length === rows.length}
                indeterminate={picked.length > 0 && picked.length < rows.length}
                onCheckedChange={(checked) =>
                  setSelected(checked ? new Set(rows.map((e) => e.id)) : new Set())
                }
              />
            ) : null}
          </span>
          <span>Date</span>
          <span>Description</span>
          <span>Category</span>
          <span className={ACCOUNT}>{account ? "" : "Account"}</span>
          <span className="text-right">Amount</span>
        </div>
        {pending.map((line, i) => (
          <PendingRow
            // oxlint-disable-next-line react/no-array-index-key -- a bank's pending lines, in its order.
            key={i}
            line={line}
            account={account ? undefined : accounts.find((a) => a.id === line.accountId)}
          />
        ))}
        {waiting.map((w) => (
          <WaitingRow
            key={w.input.key}
            waiting={w}
            account={accounts.find((a) => a.id === w.input.accountId)}
            named={!account}
          />
        ))}
        {entries.isPending ? (
          <RowsLoading />
        ) : rows.length === 0 ? (
          <div className={centered}>
            {entries.error ? (
              <EmptyState
                title="Couldn't load the entries"
                description={errorText(entries.error)}
              />
            ) : filtered(f) ? (
              <EmptyState
                title="No entries match"
                description="Try other words or fewer filters."
              />
            ) : (
              <EmptyState
                title="No entries yet"
                description="Import a statement from your bank (CSV, Excel or CODA), or add an entry by hand."
                actions={
                  writable ? (
                    <Button
                      onClick={() =>
                        openDialog({ type: "import", workspace, accountId: account?.id })
                      }
                    >
                      Import statement
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        ) : (
          <div className="relative" style={{ height: virtual.getTotalSize() }}>
            {shown.map((v) => {
              const entry = rows[v.index]!;
              return (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  top={v.start}
                  open={entry.id === item}
                  selected={selected.has(entry.id)}
                  writable={writable}
                  categories={categories}
                  owed={owedBy.get(entry.tabId ?? "")}
                  accountName={account ? null : (accountNames.get(entry.accountId) ?? "")}
                  onOpen={() => go({ item: entry.id })}
                  onToggle={() => toggle(entry.id)}
                  onCategorize={(id) => categorize([entry.id], id)}
                />
              );
            })}
          </div>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-4 border-t border-border/60 px-4 text-xs text-muted-foreground tabular-nums">
        {totals.length === 0 ? <span>No entries</span> : null}
        {totals.map((t) => (
          <span key={t.currency} className="flex items-center gap-3">
            <span>{count(t.count)}</span>
            <span>In {formatMoney(t.inMinor, t.currency)}</span>
            <span>Out {formatMoney(t.outMinor, t.currency)}</span>
            <span>Net {formatMoney(t.inMinor + t.outMinor, t.currency, true)}</span>
            {t.transfers ? <span>Transfers left out: {t.transfers}</span> : null}
          </span>
        ))}
        {entries.isFetching && !entries.isPending ? <span>Updating…</span> : null}
      </div>
    </div>
  );
}

const count = (n: number, capital = false) =>
  n === 1 ? (capital ? "An entry" : "an entry") : `${n.toLocaleString()} entries`;

function RowsLoading() {
  return (
    <div className="flex flex-col">
      {["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => (
        <div key={k} className={cn(COLUMNS, "px-4")} style={{ height: ROW_HEIGHT }}>
          <span />
          <span className="h-3 w-12 animate-pulse rounded bg-foreground/[0.06]" />
          <span className="h-3 w-2/3 animate-pulse rounded bg-foreground/[0.06]" />
          <span className="h-3 w-24 animate-pulse rounded bg-foreground/[0.06]" />
          <span className={ACCOUNT} />
          <span className="h-3 w-16 animate-pulse justify-self-end rounded bg-foreground/[0.06]" />
        </div>
      ))}
    </div>
  );
}

function EntryRow({
  entry,
  top,
  open,
  selected,
  writable,
  categories,
  owed,
  accountName,
  onOpen,
  onToggle,
  onCategorize,
}: {
  entry: Entry;
  top: number;
  open: boolean;
  selected: boolean;
  writable: boolean;
  categories: Category[];
  /** Whose tab it is on. */
  owed: string | undefined;
  accountName: string | null;
  onOpen: () => void;
  onToggle: () => void;
  onCategorize: (id: string | null) => void;
}) {
  const title = entry.merchant ?? entry.counterparty ?? entry.description;
  const detail = [title === entry.description ? null : entry.description, entry.note]
    .filter(Boolean)
    .join(" · ");
  const category = entry.pairedWith
    ? "Transfer"
    : entry.splits.length
      ? `Split in ${entry.splits.length}`
      : (categoryLabel(categories, entry.categoryId) ?? (owed ? `Owed · ${owed}` : null));
  return (
    <div
      role="row"
      aria-selected={open}
      onClick={onOpen}
      className={cn(
        COLUMNS,
        "group absolute inset-x-0 cursor-pointer border-b border-border/40 px-4 text-sm",
        open
          ? "bg-foreground/[0.06]"
          : selected
            ? "bg-foreground/[0.04]"
            : "hover:bg-foreground/[0.03]",
      )}
      style={{ top, height: ROW_HEIGHT }}
    >
      <span onClick={(e) => e.stopPropagation()}>
        {writable ? (
          <Checkbox
            aria-label="Select entry"
            checked={selected}
            onCheckedChange={onToggle}
            className={cn(
              !selected && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
            )}
          />
        ) : null}
      </span>
      <span className="text-muted-foreground tabular-nums">{shortDay(entry.bookedOn)}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <button
          type="button"
          className="truncate text-left font-medium text-foreground outline-none focus-visible:underline"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          {title}
          {entry.proofIds.length ? (
            <PaperclipIcon
              aria-label="Has proof"
              className="ml-1.5 inline size-3 text-muted-foreground"
            />
          ) : null}
        </button>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      <span className="min-w-0" onClick={(e) => e.stopPropagation()}>
        {writable && entry.splits.length === 0 && !entry.pairedWith ? (
          <CategoryPicker
            categories={categories}
            value={entry.categoryId}
            none="No category"
            onPick={onCategorize}
          >
            <button
              type="button"
              className={cn(
                "-ml-1.5 max-w-full truncate rounded-md px-1.5 py-0.5 text-left text-body outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-focus-ring",
                category ? "text-foreground" : "text-faint-foreground",
              )}
            >
              {category ?? "Categorize"}
            </button>
          </CategoryPicker>
        ) : (
          <span
            className={cn(
              "block truncate text-body",
              entry.pairedWith ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {category}
          </span>
        )}
      </span>
      <span className={cn(ACCOUNT, "truncate text-body text-muted-foreground")}>{accountName}</span>
      <Money
        minor={entry.amountMinor}
        currency={entry.currency}
        className="text-right font-medium"
      />
    </div>
  );
}

function PendingRow({ line, account }: { line: PendingLine; account?: Account }) {
  return (
    <div
      className={cn(COLUMNS, "border-b border-border/40 px-4 text-sm text-muted-foreground")}
      style={{ height: ROW_HEIGHT }}
    >
      <span />
      <span className="tabular-nums">{line.bookedOn ? shortDay(line.bookedOn) : ""}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-medium">{line.description}</span>
        <span className="truncate text-xs">Pending at the bank</span>
      </span>
      <span />
      <span className={cn(ACCOUNT, "truncate text-body")}>{account?.name}</span>
      <span className="text-right font-medium tabular-nums">
        {formatMoney(line.amountMinor, line.currency)}
      </span>
    </div>
  );
}

function WaitingRow({
  waiting,
  account,
  named,
}: {
  waiting: Waiting;
  account?: Account;
  /** Whether the list names each row's account: not when it shows one account. */
  named: boolean;
}) {
  const { input, error } = waiting;
  const refresh = useRefresh();
  return (
    <div
      className={cn(COLUMNS, "border-b border-border/40 px-4 text-sm")}
      style={{ height: ROW_HEIGHT }}
    >
      <span />
      <span className="text-muted-foreground tabular-nums">{shortDay(input.bookedOn)}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-medium text-foreground">{input.description}</span>
        <span
          className={cn(
            "truncate text-xs",
            error ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {error ?? "Waiting to be sent"}
        </span>
      </span>
      <span>
        {error ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => void accountingApi.discardWaiting(input.key).then(() => refresh())}
          >
            Discard
          </Button>
        ) : null}
      </span>
      <span className={cn(ACCOUNT, "truncate text-body text-muted-foreground")}>
        {named ? account?.name : null}
      </span>
      <span className="text-right font-medium text-muted-foreground tabular-nums">
        {account ? formatMoney(input.amountMinor, account.currency) : null}
      </span>
    </div>
  );
}
