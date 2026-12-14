import { aliasMailboxesOf } from "@otter/extension-mail/client/alias-mailboxes";
import { useAccounts, useSyncStatus } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { useOtterAccount } from "@otter/client/otter-account";
import {
  isAccountConnection,
  type AccountConnection,
  type ConnectionSummary,
} from "@otter/contracts";
import { DropdownMenuItem } from "@otter/ui/components/dropdown-menu";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, CircleUserRoundIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, type ComponentType, type ReactNode } from "react";
import {
  ExtensionIcon,
  ConnectionExtensionPage,
  connectionExtensions,
} from "../extensions/connection-settings";
import { useExtensionState } from "../extensions/registry";
import { WorkspaceIcon } from "../extensions/workspace-icon";
import { useConnections } from "@otter/client/connections";
import { ProviderMark } from "@otter/extension-mail/ui/provider-mark";
import { StatusText, accountStatus } from "@otter/extension-mail/ui/sync-health";
import { AccountAvatar, SignInState } from "./account-appearance";
import { AccountPage, AliasPage } from "./account-page";
import { useAccountServices } from "./account-service-access";
import { AddAccountButton, SERVICE_DETAILS } from "./account-services";
import { OtterAccountPane, OtterAvatar, useOtterServices } from "./otter-account-pane";
import { searchableSetting } from "./settings-catalog";

const OTTER_ACCOUNT = "otter";

/** Settings found by search that are an account's: they open the first account's page. */
const ACCOUNT_SETTINGS = new Set(
  (
    [
      "mailbox-status",
      "account-services",
      "mailbox-display-name",
      "mailbox-color",
      "mailbox-picture",
      "signature",
      "send-as",
      "own-mailbox",
      "alias-mail-in-parent",
      "alias-mailbox",
      "remove-mailbox",
    ] as const
  ).map((id) => searchableSetting(id).id),
);

export function AccountsPane({ item, target }: { item?: string; target?: string }) {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const { data: connections = [] } = useConnections();
  const services = connections.filter((row) => row.source !== "account");
  const accounts = accountsQuery.data ?? [];
  const account = accounts.find((a) => a.id === item);
  const opens = !item && target && ACCOUNT_SETTINGS.has(target) ? accounts[0]?.id : undefined;
  useEffect(() => {
    if (!opens) return;
    void navigate({
      to: "/settings/$pane/$item",
      params: { pane: "accounts", item: opens },
      search: { target },
      replace: true,
    });
  }, [opens, target, navigate]);
  if (item === OTTER_ACCOUNT) return <OtterAccountPane />;
  if (account) return <AccountPage key={account.id} account={account} />;
  if (item) {
    const alias = accounts.flatMap((a) => aliasMailboxesOf(a, accounts)).find((a) => a.id === item);
    return alias ? (
      <AliasPage key={alias.id} entry={alias} />
    ) : (
      <ConnectionExtensionPage id={item} />
    );
  }

  const open = (item: string) =>
    void navigate({ to: "/settings/$pane/$item", params: { pane: "accounts", item } });
  return (
    <SettingsPageContainer
      searchId={searchableSetting("connections").id}
      title="Accounts"
      description="Your Otter account, and the accounts you've signed in to with what Otter uses from each."
      action={
        <AddAccountButton
          onAdded={(account) => open(account.id)}
          services={connectionExtensions().map((extension) => {
            const Icon = extension.Icon;
            return (
              <DropdownMenuItem
                key={extension.manifest.id}
                icon={Icon ? <Icon /> : undefined}
                onClick={() => open(extension.manifest.id)}
              >
                {extension.manifest.name}
              </DropdownMenuItem>
            );
          })}
        />
      }
    >
      <SettingsSection title="Otter account">
        <OtterAccountRow onOpen={() => open(OTTER_ACCOUNT)} />
      </SettingsSection>
      <SettingsSection title="Connected accounts">
        {accounts.length > 0 ? (
          <ConnectedAccountRows
            accounts={accounts}
            connections={connections.filter(isAccountConnection)}
            onOpen={open}
          />
        ) : services.length === 0 ? (
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading accounts…" : "No accounts yet"}
            description="Add a Google, Microsoft or iCloud account, or any mailbox that works with IMAP, and choose what Otter uses from it."
          />
        ) : null}
        <ConnectedServiceRows connections={services} />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const DriveIcon = (props: { className?: string }) => <WorkspaceIcon id="drive" {...props} />;

/** The services a row's account is used for, as icons; those turned off aren't shown. */
function ServiceIcons({
  services,
}: {
  services: { label: string; Icon: ComponentType<{ className?: string }>; on: boolean }[];
}) {
  const on = services.filter((s) => s.on);
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
      {on.map(({ label, Icon }) => (
        <Icon key={label} aria-hidden className="size-3.5" />
      ))}
      <span className="sr-only">{on.map((s) => s.label).join(", ") || "Nothing turned on"}</span>
    </span>
  );
}

function AccountLink({
  label,
  onOpen,
  children,
}: {
  label: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <div
      data-slot="settings-row"
      className="relative flex min-h-[60px] items-center gap-3 px-4 py-2.5 hover:bg-sidebar-row-hover active:bg-row-highlight"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        onClick={onOpen}
        aria-label={label}
      />
      <span className="pointer-events-none contents">
        {children}
        <ChevronRightIcon className="size-4 text-muted-foreground" />
      </span>
    </div>
  );
}

function OtterAccountRow({ onOpen }: { onOpen: () => void }) {
  const state = useOtterAccount();
  const user = state?.user;
  const { drive } = useOtterServices();
  return (
    <AccountLink label="Open Otter account" onOpen={onOpen}>
      {user ? (
        <OtterAvatar user={user} className="size-8" />
      ) : (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-surface">
          <CircleUserRoundIcon className="size-4 text-muted-foreground" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
          <span className="truncate">{user ? (user.name ?? user.email) : "Sign in to Otter"}</span>
          {user ? (
            <ServiceIcons
              services={[
                { label: "Sync", Icon: RefreshCwIcon, on: true },
                ...(drive === null ? [] : [{ label: "Drive", Icon: DriveIcon, on: drive }]),
              ]}
            />
          ) : null}
        </span>
        <span className="block truncate text-body leading-[18px] text-muted-foreground">
          {user ? user.email : "Your mailboxes, agents, chats and drives on every device you use"}
        </span>
      </span>
    </AccountLink>
  );
}

function ConnectedAccountRows({
  accounts,
  connections,
  onOpen,
}: {
  accounts: readonly MailAccount[];
  connections: readonly AccountConnection[];
  onOpen: (id: string) => void;
}) {
  return accounts.map((account) => (
    <AccountRow
      key={account.id}
      account={account}
      connection={connections.find((connection) => connection.id === account.id)}
      onOpen={() => onOpen(account.id)}
    />
  ));
}

function AccountRow({
  account,
  connection,
  onOpen,
}: {
  account: MailAccount;
  connection: AccountConnection | undefined;
  onOpen: () => void;
}) {
  const enabled = useAccountServices(account);
  const sync = useSyncStatus(enabled.mail ? account.id : null) ?? undefined;
  const status = accountStatus(account, sync);
  const needsPermission = connection?.resources.some(
    (resource) => enabled[resource.kind] && resource.needs.length > 0,
  );

  return (
    <AccountLink label={`Open ${account.email}`} onOpen={onOpen}>
      <AccountAvatar account={account} size="lg" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
          <ProviderMark account={account} />
          <span className="truncate">{account.email}</span>
          {connection ? (
            <ServiceIcons
              services={connection.resources.map((r) => ({
                label: SERVICE_DETAILS[r.kind].label,
                Icon: SERVICE_DETAILS[r.kind].Icon,
                on: enabled[r.kind],
              }))}
            />
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
          {enabled.mail ? (
            <StatusText status={status} className="shrink-0" />
          ) : (
            <SignInState account={account} />
          )}
          {account.sharedVia && (
            <span className="truncate">· Shared through {account.sharedVia}</span>
          )}
          {needsPermission ? (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0 text-foreground">Needs permission</span>
            </>
          ) : null}
        </span>
      </span>
    </AccountLink>
  );
}

function ConnectedServiceRows({ connections }: { connections: readonly ConnectionSummary[] }) {
  const { available } = useExtensionState();
  const navigate = useNavigate();
  return connections.map((row) => {
    const extension = available.find(({ manifest }) =>
      manifest.contributes.connectionProviders?.some(({ id }) => id === row.provider),
    );
    const agent = row.source === "agent";
    const installed = row.source === "catalog";
    const pane = agent ? "agents" : installed ? "extensions" : "accounts";
    const item = agent
      ? row.id.slice(row.provider.length + 1)
      : (extension?.manifest.id ?? row.provider);
    const label = row.label === row.title ? row.title : row.title + " · " + row.label;
    const status = !row.resources.some((resource) => resource.enabled)
      ? "Turned off"
      : row.signedIn
        ? "Connected on this device"
        : "Check connection";
    return (
      <AccountLink
        key={row.id}
        label={`Open ${label}`}
        onOpen={() => void navigate({ to: "/settings/$pane/$item", params: { pane, item } })}
      >
        <ExtensionIcon extension={extension} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2 text-sm text-foreground">
            <span className="truncate">{label}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {agent ? "Agent" : installed ? "Tasks" : extension?.connection?.provides}
            </span>
          </span>
          <span className="block text-body leading-[18px] text-muted-foreground">{status}</span>
        </span>
      </AccountLink>
    );
  });
}
