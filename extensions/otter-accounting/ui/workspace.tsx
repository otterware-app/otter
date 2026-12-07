import { type WorkspaceMainProps, type WorkspaceProps } from "@otter/otter-web/extension-kit";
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
import {
  SidebarAction,
  SidebarBody,
  SidebarSection,
  SidebarSectionAction,
  SidebarSwitcher,
} from "@otter/ui/components/sidebar";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowLeftRightIcon,
  ArrowUpDownIcon,
  BanknoteIcon,
  Building2Icon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CreditCardIcon,
  DownloadIcon,
  HandCoinsIcon,
  HistoryIcon,
  LandmarkIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PencilIcon,
  PiggyBankIcon,
  RefreshCwIcon,
  PlusIcon,
  SearchIcon,
  TagsIcon,
  TriangleAlertIcon,
  UnplugIcon,
  UploadIcon,
  UserIcon,
  WalletIcon,
  WandSparklesIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

import {
  accountingApi,
  type Account,
  type Category,
  type Entry,
  type Feed,
  type PendingLine,
  type Waiting,
  type Workspace,
} from "../shared/api";
import {
  FORECAST,
  HOME,
  NO_FILTERS,
  PERIODS,
  SORTS,
  categoryLabel,
  currentWorkspace,
  entryFilter,
  filtered,
  locationOf,
  owedText,
  placeOf,
  shortDay,
  type Filters,
  type Period,
} from "../shared/filters";
import {
  errorText,
  useAccountingStatus,
  useCategories,
  useEntries,
  useFeeds,
  useForecast,
  useOverview,
  useRefresh,
  useTabs,
  useWaiting,
  useWorkspaces,
} from "../shared/hooks";
import { formatMoney } from "../shared/money";
import { openDialog, useChange } from "./actions";
import { CategoryPicker } from "./category-picker";
import { EntryPanel } from "./entry";
import { ForecastView, runsShort } from "./forecast";
import { Money } from "./money";

export { HOME };

const KIND_ICONS: Record<Account["kind"], ComponentType<{ className?: string }>> = {
  bank: LandmarkIcon,
  savings: PiggyBankIcon,
  card: CreditCardIcon,
  cash: WalletIcon,
};

let filters: Filters = NO_FILTERS;
const listeners = new Set<() => void>();

function setFilters(patch: Partial<Filters>) {
  filters = { ...filters, ...patch };
  for (const listener of listeners) listener();
}

function useFilters(): Filters {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => filters,
  );
}

function usePlace(location: string) {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = useWorkspaces(connected);
  const place = placeOf(location);
  const workspace = currentWorkspace(workspaces.data ?? [], place);
  const overview = useOverview(workspace?.id);
  const account = overview.data?.accounts.find((a) => a.id === place.account) ?? null;
  return {
    signedOut: status.data !== undefined && !connected,
    workspaces: workspaces.data ?? [],
    workspace,
    overview: overview.data,
    account,
    forecast: place.forecast,
    loading:
      status.isPending ||
      (connected && (workspaces.isPending || (workspace && overview.isPending))),
    error:
      (workspaces.data ? null : workspaces.error) ??
      (overview.data ? null : overview.error) ??
      null,
  };
}

/** A switcher's mark: the workspace's kind on a small tile. */
const Mark = ({ icon }: { icon: ReactNode }) => (
  <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-sidebar-row-hover text-sidebar-foreground [&>svg]:size-3">
    {icon}
  </span>
);

const WorkspaceMark = ({ workspace }: { workspace: Workspace }) => (
  <Mark icon={workspace.kind === "holding" ? <Building2Icon /> : <UserIcon />} />
);

const NEW_WORKSPACE = "__new__";

export function AccountingSidebar({ location, go }: WorkspaceProps) {
  const { workspaces, workspace, overview, account, forecast, signedOut } = usePlace(location);
  const feeds = useFeeds(workspace?.id);
  const short = runsShort(useForecast(workspace?.id).data);
  const tabs = useTabs(workspace?.id).data ?? [];
  const f = useFilters();
  if (signedOut || !workspace) return <div className="flex min-h-0 min-w-0 flex-1 flex-col" />;
  const accounts = overview?.accounts ?? [];
  const open = accounts.filter((a) => !a.archived);
  const archived = accounts.filter((a) => a.archived);
  const writable = workspace.role !== "viewer";
  const show = (accountId: string | null, patch: Partial<Filters> = {}) => {
    setFilters({ ...NO_FILTERS, sort: f.sort, ...patch });
    go({ location: locationOf(workspace.id, accountId) });
  };
  const everything = account === null && !forecast && !f.tab && f.category !== "none";
  const troubled = new Set(
    (feeds.data ?? []).filter((feed) => feed.status !== "connected").map((feed) => feed.accountId),
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {writable ? (
        <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
          <SidebarAction
            icon={<PlusIcon />}
            label="Add entry"
            onClick={() => openDialog({ type: "entry", workspace, accountId: account?.id })}
          />
          <SidebarAction
            icon={<UploadIcon />}
            label="Import statement"
            onClick={() => openDialog({ type: "import", workspace, accountId: account?.id })}
          />
          <SidebarAction
            icon={<LandmarkIcon />}
            label="Connect bank"
            onClick={() => openDialog({ type: "connect", workspace })}
          />
        </div>
      ) : null}
      <div className="flex shrink-0 flex-col px-(--sidebar-content-inset) pt-3">
        <SidebarSwitcher
          selectedId={workspace.id}
          onSelect={(id) => {
            if (id === NEW_WORKSPACE)
              openDialog({ type: "workspace", onCreated: (made) => go({ location: made }) });
            else {
              setFilters(NO_FILTERS);
              go({ location: id });
            }
          }}
          items={[
            ...workspaces.map((w) => ({
              id: w.id,
              label: w.name,
              icon: <WorkspaceMark workspace={w} />,
            })),
            { id: NEW_WORKSPACE, label: "New workspace…", icon: <Mark icon={<PlusIcon />} /> },
          ]}
        />
      </div>
      <SidebarBody>
        <PlaceRow
          icon={<BanknoteIcon />}
          title="All accounts"
          selected={everything}
          onClick={() => show(null)}
          trailing={(overview?.balances ?? []).map((b) => (
            <span key={b.currency}>{formatMoney(b.balanceMinor, b.currency)}</span>
          ))}
        />
        {open.length ? (
          <PlaceRow
            icon={<CalendarClockIcon />}
            title="Forecast"
            selected={forecast}
            onClick={() => go({ location: locationOf(workspace.id, FORECAST) })}
            trailing={
              short ? (
                <TriangleAlertIcon
                  aria-label="An account runs short"
                  className="size-3 text-warning"
                />
              ) : undefined
            }
          />
        ) : null}
        {overview?.uncategorized ? (
          <PlaceRow
            icon={<CircleDashedIcon />}
            title="Uncategorized"
            selected={account === null && !forecast && !f.tab && f.category === "none"}
            onClick={() => show(null, { category: "none" })}
            trailing={<span>{overview.uncategorized}</span>}
          />
        ) : null}
        {overview?.proofsToMatch ? (
          <PlaceRow
            icon={<PaperclipIcon />}
            title="Receipts to match"
            onClick={() => openDialog({ type: "proofs", workspace })}
            trailing={<span>{overview.proofsToMatch}</span>}
          />
        ) : null}
        {overview?.transfersToPair && writable ? (
          <PlaceRow
            icon={<ArrowLeftRightIcon />}
            title="Transfers to pair"
            onClick={() => openDialog({ type: "transfers", workspace })}
            trailing={<span>{overview.transfersToPair}</span>}
          />
        ) : null}
        <SidebarSection
          title="Accounts"
          action={
            writable ? (
              <SidebarSectionAction
                label="New account"
                onClick={() => openDialog({ type: "account", workspace })}
              />
            ) : undefined
          }
        >
          {open.map((a) => (
            <AccountRow
              key={a.id}
              account={a}
              selected={a.id === account?.id}
              troubled={troubled.has(a.id)}
              onOpen={show}
            />
          ))}
          {open.length === 0 ? (
            <p className="px-2 py-2 text-body text-sidebar-muted-foreground">No accounts yet.</p>
          ) : null}
        </SidebarSection>
        {archived.length ? (
          <SidebarSection title="Archived" defaultOpen={false}>
            {archived.map((a) => (
              <AccountRow
                key={a.id}
                account={a}
                selected={a.id === account?.id}
                troubled={false}
                onOpen={show}
              />
            ))}
          </SidebarSection>
        ) : null}
        {tabs.length || writable ? (
          <SidebarSection
            title="Money owed"
            action={
              writable ? (
                <SidebarSectionAction
                  label="Someone new"
                  onClick={() => openDialog({ type: "tab", workspace })}
                />
              ) : undefined
            }
          >
            {tabs.map((t) => (
              <PlaceRow
                key={t.id}
                icon={<HandCoinsIcon />}
                title={t.name}
                selected={account === null && !forecast && f.tab === t.id}
                onClick={() => show(null, { tab: t.id })}
                trailing={
                  t.archived ? (
                    <span>Archived</span>
                  ) : (
                    t.balances
                      .filter((b) => b.balanceMinor !== 0)
                      .map((b) => (
                        <span key={b.currency}>{formatMoney(b.balanceMinor, b.currency)}</span>
                      ))
                  )
                }
              />
            ))}
            {tabs.length === 0 ? (
              <p className="px-2 py-2 text-body text-sidebar-muted-foreground">
                Nobody owes, nothing owed.
              </p>
            ) : null}
          </SidebarSection>
        ) : null}
        <SidebarSection title="Workspace">
          <PlaceRow
            icon={<TagsIcon />}
            title="Categories"
            onClick={() => openDialog({ type: "categories", workspace })}
          />
          <PlaceRow
            icon={<WandSparklesIcon />}
            title="Rules"
            onClick={() => openDialog({ type: "rules", workspace })}
          />
          <PlaceRow
            icon={<HistoryIcon />}
            title="History"
            onClick={() => openDialog({ type: "history", workspace })}
          />
        </SidebarSection>
      </SidebarBody>
    </div>
  );
}

function AccountRow({
  account,
  selected,
  troubled,
  onOpen,
}: {
  account: Account;
  selected: boolean;
  /** Its bank connection has stopped: consent ran out, or the last sync failed. */
  troubled: boolean;
  onOpen: (accountId: string) => void;
}) {
  const Icon = KIND_ICONS[account.kind];
  return (
    <PlaceRow
      icon={<Icon />}
      title={account.name}
      selected={selected}
      onClick={() => onOpen(account.id)}
      trailing={
        <span className="flex items-center gap-1.5">
          {troubled ? (
            <TriangleAlertIcon
              aria-label="Its bank connection needs you"
              className="size-3 text-warning"
            />
          ) : null}
          {formatMoney(account.balanceMinor, account.currency)}
        </span>
      }
    />
  );
}

/** A row of the sidebar with what it holds at its right: a balance, a count. */
function PlaceRow({
  icon,
  title,
  selected = false,
  trailing,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  selected?: boolean;
  trailing?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-body font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring [&>svg]:size-3.5 [&>svg]:shrink-0",
        selected
          ? "bg-sidebar-row-selected text-sidebar-foreground"
          : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {trailing ? (
        <span className="flex shrink-0 flex-col items-end text-xs font-normal text-sidebar-muted-foreground tabular-nums">
          {trailing}
        </span>
      ) : null}
    </button>
  );
}

function TitleBar({
  leading,
  trailing,
  children,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-toolbar=""
      className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-4"
    >
      {leading}
      {children}
      {trailing}
    </div>
  );
}

const centered = "flex h-full min-h-64 items-center justify-center";

export function AccountingMain({
  location,
  item,
  go,
  titleLeading,
  titleTrailing,
}: WorkspaceMainProps) {
  const { workspace, overview, account, forecast, signedOut, loading, error } = usePlace(location);
  const categories = useCategories(workspace?.id).data ?? [];
  const feeds = useFeeds(workspace?.id).data ?? [];
  const f = useFilters();
  const tabs = useTabs(workspace?.id).data ?? [];
  const tab = account || forecast ? undefined : tabs.find((t) => t.id === f.tab);

  if (signedOut)
    return (
      <Shell leading={titleLeading} trailing={titleTrailing} title="Accounting">
        <div className={centered}>
          <EmptyState
            title="Sign in to Otter"
            description="Accounting is part of your Otter account. Sign in to it in Settings, under Accounts."
          />
        </div>
      </Shell>
    );
  if (!workspace || !overview)
    return (
      <Shell leading={titleLeading} trailing={titleTrailing} title="Accounting">
        <div className={centered}>
          {loading ? null : (
            <EmptyState
              title="Accounting can't be reached"
              description={error ? errorText(error) : "Try again in a moment."}
            />
          )}
        </div>
      </Shell>
    );

  const writable = workspace.role !== "viewer";
  const feed = account ? feeds.find((f) => f.accountId === account.id) : undefined;
  const balance = account
    ? [{ currency: account.currency, balanceMinor: account.balanceMinor }]
    : overview.balances;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <h1 className="truncate text-sm font-medium text-foreground">
            {forecast ? "Forecast" : tab ? tab.name : account ? account.name : workspace.name}
          </h1>
          <span className="truncate text-sm text-muted-foreground tabular-nums">
            {forecast
              ? workspace.name
              : tab
                ? owedText(tab, formatMoney)
                : balance.map((b) => formatMoney(b.balanceMinor, b.currency)).join(" · ")}
          </span>
          {tab && writable ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="no-drag"
              onClick={() => openDialog({ type: "tab", workspace, tab })}
            >
              Edit
            </Button>
          ) : null}
          {feed ? <FeedStatus workspace={workspace} feed={feed} writable={writable} /> : null}
        </div>
        {writable ? (
          <>
            <Button
              size="sm"
              className="no-drag"
              onClick={() => openDialog({ type: "import", workspace, accountId: account?.id })}
            >
              <UploadIcon />
              Import
            </Button>
            <Button
              size="sm"
              variant="primary"
              className="no-drag"
              onClick={() => openDialog({ type: "entry", workspace, accountId: account?.id })}
            >
              <PlusIcon />
              Add entry
            </Button>
          </>
        ) : null}
        <PlaceMenu workspace={workspace} account={account} feed={feed} go={go} />
      </TitleBar>
      <div className="flex min-h-0 flex-1">
        {overview.accounts.length === 0 ? (
          <div className={cn(centered, "flex-1")}>
            <EmptyState
              title={`${workspace.name} has no accounts yet`}
              description="Connect a bank and its account arrives with its history. Or add accounts yourself (a bank account, savings, a card, your wallet), then import statements or add entries by hand."
              actions={
                writable ? (
                  <>
                    <Button
                      variant="primary"
                      onClick={() => openDialog({ type: "connect", workspace })}
                    >
                      Connect bank
                    </Button>
                    <Button onClick={() => openDialog({ type: "account", workspace })}>
                      New account
                    </Button>
                  </>
                ) : undefined
              }
            />
          </div>
        ) : forecast ? (
          <ForecastView
            workspace={workspace}
            accounts={overview.accounts}
            onOpen={(id) => go({ item: id })}
          />
        ) : (
          <Ledger
            key={`${workspace.id}:${account?.id ?? ""}`}
            workspace={workspace}
            account={account}
            accounts={overview.accounts}
            categories={categories}
            item={item}
            go={go}
          />
        )}
        {item ? (
          <EntryPanel
            key={item}
            workspace={workspace}
            id={item}
            accounts={overview.accounts}
            categories={categories}
            onClose={() => go({})}
            onOpen={(id) => go({ item: id })}
          />
        ) : null}
      </div>
    </div>
  );
}

function Shell({
  leading,
  trailing,
  title,
  children,
}: {
  leading: ReactNode;
  trailing: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitleBar leading={leading} trailing={trailing}>
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title}</h1>
      </TitleBar>
      {children}
    </div>
  );
}

/** How an account's bank connection is doing, and the way to mend it. */
function FeedStatus({
  workspace,
  feed,
  writable,
}: {
  workspace: Workspace;
  feed: Feed;
  writable: boolean;
}) {
  if (feed.status === "connected")
    return (
      <span className="truncate text-xs text-muted-foreground">
        {feed.bank.name}
        {feed.lastSyncedAt
          ? `, synced ${new Date(feed.lastSyncedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
          : ""}
      </span>
    );
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-warning">
      <TriangleAlertIcon className="size-3.5 shrink-0" />
      <span className="truncate">{feed.error ?? "Its bank connection stopped."}</span>
      {writable && feed.status === "expired" ? (
        <Button
          size="xs"
          className="no-drag shrink-0"
          onClick={() => openDialog({ type: "connect", workspace, bank: feed.bank })}
        >
          Reconnect
        </Button>
      ) : null}
    </span>
  );
}

function PlaceMenu({
  workspace,
  account,
  feed,
  go,
}: {
  workspace: Workspace;
  account: Account | null;
  feed: Feed | undefined;
  go: WorkspaceProps["go"];
}) {
  const f = useFilters();
  const refresh = useRefresh();
  const writable = workspace.role !== "viewer";
  const bank = (run: () => Promise<unknown>, done: string) =>
    run().then(
      () => {
        toast.success(done);
        return refresh(workspace.id);
      },
      (error) => toast.error(errorText(error)),
    );
  const save = (format: "csv" | "json") =>
    void accountingApi
      .exportFile(workspace.id, {
        ...(format === "csv" ? entryFilter(account?.id ?? null, f) : {}),
        format,
      })
      .then(
        (saved) => saved && toast.success("Exported"),
        (error) => toast.error(errorText(error)),
      );
  const owner = workspace.role === "owner";
  return (
    <DropdownMenu>
      <HintTooltip label="More">
        <DropdownMenuTrigger render={<IconButton label="More" className="no-drag" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem icon={<DownloadIcon />} onClick={() => save("csv")}>
          Export these entries (CSV)
        </DropdownMenuItem>
        <DropdownMenuItem icon={<DownloadIcon />} onClick={() => save("json")}>
          Export the whole workspace
        </DropdownMenuItem>
        {account && writable ? (
          <>
            <DropdownMenuSeparator />
            {feed ? (
              <>
                <DropdownMenuItem
                  icon={<RefreshCwIcon />}
                  onClick={() =>
                    void bank(() => accountingApi.syncFeeds(workspace.id, feed.id), "Synced")
                  }
                >
                  Sync with {feed.bank.name} now
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<UnplugIcon />}
                  onClick={() =>
                    void bank(
                      () => accountingApi.disconnectBank(workspace.id, feed.id),
                      `Disconnected ${feed.bank.name}. Its entries stay.`,
                    )
                  }
                >
                  Disconnect {feed.bank.name}
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuItem
                icon={<LandmarkIcon />}
                onClick={() => openDialog({ type: "connect", workspace, accountId: account.id })}
              >
                Connect its bank…
              </DropdownMenuItem>
            )}
          </>
        ) : null}
        {account && workspace.role !== "viewer" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              icon={<PencilIcon />}
              onClick={() => openDialog({ type: "account", workspace, account })}
            >
              Edit account…
            </DropdownMenuItem>
          </>
        ) : null}
        {owner ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              icon={<PencilIcon />}
              onClick={() => openDialog({ type: "workspace", workspace })}
            >
              Rename workspace…
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              icon={<XIcon />}
              onClick={() =>
                openDialog({
                  type: "deleteWorkspace",
                  workspace,
                  onDeleted: () => go({ location: HOME }),
                })
              }
            >
              Delete workspace…
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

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
    <div className="flex shrink-0 items-center gap-1.5 px-4 pb-2.5">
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

const COLUMNS =
  "grid grid-cols-[1.75rem_5.5rem_minmax(0,1fr)_13rem_9rem_8.5rem] items-center gap-3";
const ROW_HEIGHT = 44;

function Ledger({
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
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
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
          <span>{account ? "" : "Account"}</span>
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
          <span />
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
      <span className="truncate text-body text-muted-foreground">{accountName}</span>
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
      <span className="truncate text-body">{account?.name}</span>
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
      <span className="truncate text-body text-muted-foreground">
        {named ? account?.name : null}
      </span>
      <span className="text-right font-medium text-muted-foreground tabular-nums">
        {account ? formatMoney(input.amountMinor, account.currency) : null}
      </span>
    </div>
  );
}
