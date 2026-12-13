import { type WorkspaceProps } from "@otter/otter-web/extension-kit";
import {
  SidebarAction,
  SidebarBody,
  SidebarSection,
  SidebarSectionAction,
  SidebarSwitcher,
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
import { type Account, type Workspace } from "../shared/api";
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

export function AccountingSidebar({ location, go }: WorkspaceProps) {
  const { workspaces, workspace, overview, account, forecast, signedOut } = usePlace(location);
  const feeds = useFeeds(workspace?.id);
  const short = runsShort(useForecast(workspace?.id).data);
  const tabs = useTabs(workspace?.id).data ?? [];
  const f = useFilters(workspace?.id);
  if (signedOut || !workspace) return <div className="flex min-h-0 min-w-0 flex-1 flex-col" />;
  const accounts = overview?.accounts ?? [];
  const open = accounts.filter((a) => !a.archived);
  const archived = accounts.filter((a) => a.archived);
  const writable = workspace.role !== "viewer";
  const show = (accountId: string | null, patch: Partial<Filters> = {}) => {
    setFilters(workspace.id, { ...NO_FILTERS, sort: f.sort, ...patch });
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
