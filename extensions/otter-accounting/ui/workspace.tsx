import { type WorkspaceMainProps, type WorkspaceProps } from "@otter/otter-web/extension-kit";
import { Button, IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { EmptyState } from "@otter/ui/components/empty-state";
import { TitleBar } from "@otter/ui/components/title-bar";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DownloadIcon,
  LandmarkIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  PlusIcon,
  TriangleAlertIcon,
  UnplugIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode } from "react";
import {
  accountingApi,
  type Account,
  type Category,
  type Feed,
  type Overview,
  type Tab,
  type Workspace,
} from "../shared/api";
import { HOME, entryFilter, owedText } from "../shared/filters";
import { errorText, useCategories, useFeeds, useRefresh, useTabs } from "../shared/hooks";
import { formatMoney } from "../shared/money";
import { openDialog } from "./dialog-state";
import { EntryPanel } from "./entry/entry-panel";
import { ForecastView } from "./forecast";
import { Ledger, centered } from "./ledger/ledger";
import { useAccountingAction } from "./actions";
import { useFilters, usePlace } from "./place";

export { HOME };

export function AccountingMain({
  location,
  item,
  go,
  titleLeading,
  titleTrailing,
}: WorkspaceMainProps) {
  const { workspace, overview, account, forecast, signedOut, loading, error } = usePlace(location);
  const categories = useCategories(workspace?.id).data ?? [];
  const feeds = useFeeds(workspace?.id).data;
  const f = useFilters(workspace?.id);
  const tabs = useTabs(workspace?.id).data;
  const tab = account || forecast ? undefined : tabs?.find((t) => t.id === f.tab);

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

  const { title, detail } = placeTitle(workspace, overview, account, forecast, tab);
  const feed = feeds?.find((f) => f.accountId === account?.id);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <div className="flex min-w-0 flex-1 items-baseline gap-workspace">
          <h1 className="truncate text-sm font-medium text-foreground">{title}</h1>
          <span className="truncate text-sm text-muted-foreground tabular-nums">{detail}</span>
          {tab && isWritable(workspace) ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="no-drag"
              onClick={() => openDialog({ type: "tab", workspace, tab })}
            >
              Edit
            </Button>
          ) : null}
          {feed ? (
            <FeedStatus workspace={workspace} feed={feed} writable={isWritable(workspace)} />
          ) : null}
        </div>
        <div className="no-drag toolbar-group">
          {isWritable(workspace) ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => openDialog({ type: "import", workspace, accountId: account?.id })}
              >
                <UploadIcon />
                Import
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => openDialog({ type: "entry", workspace, accountId: account?.id })}
              >
                <PlusIcon />
                Add entry
              </Button>
            </>
          ) : null}
          <PlaceMenu workspace={workspace} account={account} feed={feed} go={go} />
        </div>
      </TitleBar>
      <div className="flex min-h-0 flex-1">
        <PlaceBody
          workspace={workspace}
          accounts={overview.accounts}
          account={account}
          forecast={forecast}
          categories={categories}
          item={item}
          go={go}
        />
        {item ? (
          <EntryPanel
            key={`${workspace.id}:${item}`}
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

function PlaceBody({
  workspace,
  accounts,
  account,
  forecast,
  categories,
  item,
  go,
}: {
  workspace: Workspace;
  accounts: Account[];
  account: Account | null;
  forecast: boolean;
  categories: Category[];
  item: string | null;
  go: WorkspaceProps["go"];
}) {
  if (accounts.length === 0) return <NoAccounts workspace={workspace} />;
  if (forecast)
    return (
      <ForecastView workspace={workspace} accounts={accounts} onOpen={(id) => go({ item: id })} />
    );
  return (
    <Ledger
      key={`${workspace.id}:${account?.id ?? ""}`}
      workspace={workspace}
      account={account}
      accounts={accounts}
      categories={categories}
      item={item}
      go={go}
    />
  );
}

const isWritable = (workspace: Workspace) => workspace.role !== "viewer";

const balancesText = (balances: { currency: string; balanceMinor: number }[]) =>
  balances.map((b) => formatMoney(b.balanceMinor, b.currency)).join(" · ");

function placeTitle(
  workspace: Workspace,
  { balances }: Pick<Overview, "balances">,
  account: Account | null,
  forecast: boolean,
  tab: Tab | undefined,
) {
  if (forecast) return { title: "Forecast", detail: workspace.name };
  if (tab) return { title: tab.name, detail: owedText(tab, formatMoney) };
  if (account) return { title: account.name, detail: balancesText([account]) };
  return { title: workspace.name, detail: balancesText(balances) };
}

function NoAccounts({ workspace }: { workspace: Workspace }) {
  return (
    <div className={cn(centered, "flex-1")}>
      <EmptyState
        title={`${workspace.name} has no accounts yet`}
        description="Connect a bank and its account arrives with its history. Or add accounts yourself (a bank account, savings, a card, your wallet), then import statements or add entries by hand."
        actions={
          isWritable(workspace) ? (
            <>
              <Button variant="primary" onClick={() => openDialog({ type: "connect", workspace })}>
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
  const f = useFilters(workspace.id);
  const refresh = useRefresh();
  const writable = workspace.role !== "viewer";
  const perform = useAccountingAction();
  const bank = (run: () => Promise<unknown>, done: string) =>
    perform(run, () => {
      toast.success(done);
      return refresh(workspace.id);
    });
  const save = (format: "csv" | "json") =>
    void perform(
      () =>
        accountingApi.exportFile(workspace.id, {
          ...(format === "csv" ? entryFilter(account?.id ?? null, f) : {}),
          format,
        }),
      (saved) => saved && toast.success("Exported"),
    );
  const owner = workspace.role === "owner";
  return (
    <DropdownMenu>
      <HintTooltip label="More">
        <DropdownMenuTrigger render={<IconButton label="More" />}>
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
