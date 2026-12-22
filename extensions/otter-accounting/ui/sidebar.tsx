import { type WorkspaceProps } from "@otter/otter-web/extension-kit";
import {
  SidebarAction,
  SidebarBody,
  SidebarSection,
  SidebarSectionAction,
  SidebarSwitcher,
  sidebarRowClassName,
} from "@otter/ui/components/sidebar";
import { cn } from "@otter/ui/lib/utils";
import {
  ArrowLeftRightIcon,
  BanknoteIcon,
  Building2Icon,
  CalendarClockIcon,
  CircleDashedIcon,
  CreditCardIcon,
  HandCoinsIcon,
  HistoryIcon,
  LandmarkIcon,
  PaperclipIcon,
  PiggyBankIcon,
  PlusIcon,
  TagsIcon,
  TriangleAlertIcon,
  UploadIcon,
  UserIcon,
  WalletIcon,
  WandSparklesIcon,
} from "lucide-react";
import { type ComponentType, type ReactNode } from "react";
import { type Account, type Feed, type Tab, type Workspace } from "../shared/api";
import { FORECAST, NO_FILTERS, locationOf, type Filters } from "../shared/filters";
import { useFeeds, useForecast, useTabs } from "../shared/hooks";
import { formatMoney } from "../shared/money";
import { openDialog } from "./dialog-state";
import { runsShort } from "./forecast";
import { setFilters, useFilters, usePlace } from "./place";

const KIND_ICONS: Record<Account["kind"], ComponentType<{ className?: string }>> = {
  bank: LandmarkIcon,
  savings: PiggyBankIcon,
  card: CreditCardIcon,
  cash: WalletIcon,
};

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

const isWritable = (workspace: Workspace) => workspace.role !== "viewer";

const Balances = ({ balances }: { balances: { currency: string; balanceMinor: number }[] }) =>
  balances.map((b) => <span key={b.currency}>{formatMoney(b.balanceMinor, b.currency)}</span>);

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="px-2 py-2 text-body text-sidebar-muted-foreground">{children}</p>
);

const RunsShort = () => (
  <TriangleAlertIcon aria-label="An account runs short" className="size-3 text-warning" />
);

function overallPlace(f: Filters): { tab?: string; row?: "everything" | "uncategorized" } {
  if (f.tab) return { tab: f.tab };
  return { row: f.category === "none" ? "uncategorized" : "everything" };
}

export function AccountingSidebar({ location, go }: WorkspaceProps) {
  const { workspaces, workspace, overview, account, forecast, signedOut } = usePlace(location);
  const feeds = useFeeds(workspace?.id);
  const short = runsShort(useForecast(workspace?.id).data);
  const tabs = useTabs(workspace?.id).data ?? [];
  const f = useFilters(workspace?.id);
  if (signedOut || !workspace) return <div className="flex min-h-0 min-w-0 flex-1 flex-col" />;
  const accounts = overview?.accounts ?? [];
  const writable = isWritable(workspace);
  const show = (accountId: string | null, patch: Partial<Filters> = {}) => {
    setFilters(workspace.id, { ...NO_FILTERS, sort: f.sort, ...patch });
    go({ location: locationOf(workspace.id, accountId) });
  };
  const overall = account === null && !forecast ? overallPlace(f) : null;
  const leftToDo = [
    {
      title: "Uncategorized",
      icon: <CircleDashedIcon />,
      count: overview?.uncategorized,
      selected: overall?.row === "uncategorized",
      onClick: () => show(null, { category: "none" }),
    },
    {
      title: "Receipts to match",
      icon: <PaperclipIcon />,
      count: overview?.proofsToMatch,
      onClick: () => openDialog({ type: "proofs", workspace }),
    },
    {
      title: "Transfers to pair",
      icon: <ArrowLeftRightIcon />,
      count: writable && overview?.transfersToPair,
      onClick: () => openDialog({ type: "transfers", workspace }),
    },
  ];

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
      <div className="flex shrink-0 flex-col px-(--sidebar-content-inset) pt-(--workspace-gap)">
        <SidebarSwitcher
          selectedId={workspace.id}
          onSelect={(id) => {
            if (id === NEW_WORKSPACE)
              openDialog({ type: "workspace", onCreated: (made) => go({ location: made }) });
            else {
              setFilters(workspace.id, NO_FILTERS);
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
          selected={overall?.row === "everything"}
          onClick={() => show(null)}
          trailing={<Balances balances={overview?.balances ?? []} />}
        />
        {accounts.some((a) => !a.archived) ? (
          <PlaceRow
            icon={<CalendarClockIcon />}
            title="Forecast"
            selected={forecast}
            onClick={() => go({ location: locationOf(workspace.id, FORECAST) })}
            trailing={short ? <RunsShort /> : undefined}
          />
        ) : null}
        {leftToDo
          .filter(({ count }) => count)
          .map(({ count, ...row }) => (
            <PlaceRow key={row.title} {...row} trailing={<span>{count}</span>} />
          ))}
        <AccountSections
          workspace={workspace}
          accounts={accounts}
          selected={account?.id}
          feeds={feeds.data ?? []}
          onOpen={show}
        />
        {tabs.length || writable ? (
          <OwedSection
            workspace={workspace}
            tabs={tabs}
            selected={overall?.tab}
            onOpen={(tab) => show(null, { tab })}
          />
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

function AccountSections({
  workspace,
  accounts,
  selected,
  feeds,
  onOpen,
}: {
  workspace: Workspace;
  accounts: Account[];
  selected: string | undefined;
  feeds: Feed[];
  onOpen: (id: string) => void;
}) {
  const open = accounts.filter((a) => !a.archived);
  const archived = accounts.filter((a) => a.archived);
  const troubled = new Set(
    feeds.filter((feed) => feed.status !== "connected").map((feed) => feed.accountId),
  );
  return (
    <>
      <SidebarSection
        title="Accounts"
        action={
          isWritable(workspace) ? (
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
            selected={a.id === selected}
            troubled={troubled.has(a.id)}
            onOpen={onOpen}
          />
        ))}
        {open.length === 0 ? <Nothing>No accounts yet.</Nothing> : null}
      </SidebarSection>
      {archived.length ? (
        <SidebarSection title="Archived" defaultOpen={false}>
          {archived.map((a) => (
            <AccountRow
              key={a.id}
              account={a}
              selected={a.id === selected}
              troubled={false}
              onOpen={onOpen}
            />
          ))}
        </SidebarSection>
      ) : null}
    </>
  );
}

function OwedSection({
  workspace,
  tabs,
  selected,
  onOpen,
}: {
  workspace: Workspace;
  tabs: Tab[];
  selected: string | null | undefined;
  onOpen: (id: string) => void;
}) {
  return (
    <SidebarSection
      title="Money owed"
      action={
        isWritable(workspace) ? (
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
          selected={selected === t.id}
          onClick={() => onOpen(t.id)}
          trailing={
            t.archived ? (
              <span>Archived</span>
            ) : (
              <Balances balances={t.balances.filter((b) => b.balanceMinor !== 0)} />
            )
          }
        />
      ))}
      {tabs.length === 0 ? <Nothing>Nobody owes, nothing owed.</Nothing> : null}
    </SidebarSection>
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
        sidebarRowClassName,
        "h-auto min-h-7 px-(--sidebar-row-content-inset) [&>svg]:mx-px [&>svg]:size-3.5 [&>svg]:shrink-0",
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
