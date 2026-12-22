import { type WorkspaceProps } from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { Checkbox } from "@otter/ui/components/checkbox";
import { EmptyState } from "@otter/ui/components/empty-state";
import { cn } from "@otter/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import { TagsIcon } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { Account, Category, Workspace } from "../../shared/api";
import { entryFilter, filtered, type Filters } from "../../shared/filters";
import { errorText, useEntries, useFeeds, useTabs, useWaiting } from "../../shared/hooks";
import { formatMoney } from "../../shared/money";
import { CategoryPicker } from "../category-picker";
import { openDialog } from "../dialog-state";
import { useFilters } from "../place";
import { FilterBar } from "./filter-bar";
import {
  ACCOUNT,
  COLUMNS,
  ROW_HEIGHT,
  EntryRow,
  PendingRow,
  RowsLoading,
  WaitingRow,
} from "./rows";
import { count, useLedgerSelection } from "./use-ledger-selection";

export const centered = "flex h-full min-h-64 items-center justify-center";

function useUnbooked(workspaceId: string, account: Account | null, f: Filters) {
  const inPlace = (accountId: string) => !account || accountId === account.id;
  const waiting = (useWaiting(workspaceId).data ?? []).filter((w) => inPlace(w.input.accountId));
  const feeds = useFeeds(workspaceId).data ?? [];
  const pending = feeds
    .filter((feed) => inPlace(feed.accountId))
    .flatMap((feed) => feed.pending.map((line) => ({ ...line, accountId: feed.accountId })));
  return { waiting, pending: filtered(f) || f.tab ? [] : pending };
}

function ColumnHeads({
  selected,
  total,
  selectable,
  named,
  onSelectAll,
}: {
  selected: number;
  total: number;
  selectable: boolean;
  named: boolean;
  onSelectAll: (checked: boolean) => void;
}) {
  return (
    <div
      className={cn(
        COLUMNS,
        "sticky top-0 z-10 h-8 border-y border-border/60 scroll-header px-4 text-xs text-muted-foreground",
      )}
    >
      <span>
        {selectable && total ? (
          <Checkbox
            aria-label="Select all shown"
            checked={selected === total}
            indeterminate={selected > 0 && selected < total}
            onCheckedChange={(checked) => onSelectAll(checked)}
          />
        ) : null}
      </span>
      <span>Date</span>
      <span>Description</span>
      <span>Category</span>
      <span className={ACCOUNT}>{named ? "Account" : ""}</span>
      <span className="text-right">Amount</span>
    </div>
  );
}

function NoEntries({
  error,
  filters,
  onImport,
}: {
  error: unknown;
  filters: Filters;
  onImport: (() => void) | undefined;
}) {
  if (error) return <EmptyState title="Couldn't load the entries" description={errorText(error)} />;
  if (filtered(filters))
    return <EmptyState title="No entries match" description="Try other words or fewer filters." />;
  return (
    <EmptyState
      title="No entries yet"
      description="Import a statement from your bank (CSV, Excel or CODA), or add an entry by hand."
      actions={onImport ? <Button onClick={onImport}>Import statement</Button> : undefined}
    />
  );
}

function Totals({ entries }: { entries: ReturnType<typeof useEntries> }) {
  const totals = entries.data?.pages[0]?.totals ?? [];
  return (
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
      {entries.isFetchNextPageError ? (
        <Button size="xs" onClick={() => void entries.fetchNextPage({ cancelRefetch: false })}>
          Retry
        </Button>
      ) : null}
      {entries.isFetching && !entries.isPending ? <span>Updating…</span> : null}
    </div>
  );
}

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
  const f = useFilters(workspace.id);
  const filter = useMemo(() => entryFilter(account?.id ?? null, f), [account?.id, f]);
  const entries = useEntries(workspace.id, filter);
  const { waiting, pending } = useUnbooked(workspace.id, account, f);
  const tabs = useTabs(workspace.id).data;
  const owedBy = useMemo(() => new Map((tabs ?? []).map((t) => [t.id, t.name])), [tabs]);
  const rows = useMemo(() => entries.data?.pages.flatMap((p) => p.data) ?? [], [entries.data]);
  const { selected, selectAll, toggle, categorize } = useLedgerSelection(
    workspace.id,
    filter,
    rows,
    categories,
  );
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
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = entries;
  useEffect(() => {
    if (lastShown >= rows.length - 25 && hasNextPage && !isFetching && !isFetchNextPageError)
      void fetchNextPage({ cancelRefetch: false });
  }, [lastShown, rows.length, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);

  const accountNames = new Map(accounts.map((a) => [a.id, a.name]));

  return (
    <div className="@container/ledger flex min-h-0 min-w-0 flex-1 flex-col">
      {selected.size ? (
        <div className="flex shrink-0 flex-wrap items-center gap-workspace px-4 py-(--workspace-gap)">
          <span className="flex h-7 items-center text-sm font-medium text-foreground">
            {selected.size} selected
          </span>
          <CategoryPicker
            categories={categories}
            value={undefined}
            none="No category"
            onPick={(id) => void categorize(id)}
          >
            <Button size="sm" className="rounded-pill data-popup-open:control-pressed">
              <TagsIcon />
              Categorize
            </Button>
          </CategoryPicker>
          <Button
            size="sm"
            variant="ghost-muted"
            className="rounded-pill"
            onClick={() => selectAll(false)}
          >
            Clear selection
          </Button>
        </div>
      ) : (
        <FilterBar workspace={workspace.id} categories={categories} />
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <ColumnHeads
          selected={selected.size}
          total={rows.length}
          selectable={writable}
          named={!account}
          onSelectAll={selectAll}
        />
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
            <NoEntries
              error={entries.error}
              filters={f}
              onImport={
                writable
                  ? () => openDialog({ type: "import", workspace, accountId: account?.id })
                  : undefined
              }
            />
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
                  onCategorize={(id) => void categorize(id, entry.id)}
                />
              );
            })}
          </div>
        )}
      </div>
      <Totals entries={entries} />
    </div>
  );
}
