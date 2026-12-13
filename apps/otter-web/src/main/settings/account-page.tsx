import type { AliasMailboxEntry } from "@otter/extension-mail/client/alias-mailboxes";
import { mailApi } from "@otter/extension-mail/client/api";
import {
  grantsService,
  mailServerName,
  signsInWithPassword,
} from "@otter/extension-mail/client/capabilities";
import { useConnectionSignIn, useDisconnectAccount } from "@otter/client/connections";
import { useSyncStatus } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { ImapPasswordForm } from "@otter/extension-mail/ui/add-mailbox";
import { ProviderMark } from "@otter/extension-mail/ui/provider-mark";
import { StatusText, accountStatus, needsSignIn } from "@otter/extension-mail/ui/sync-health";
import { AccountAvatar, SignInState } from "./account-appearance";
import { useAccountServices, useOfferedServices } from "./account-service-access";
import { AccountServices, CancelSignIn } from "./account-services";
import { IPhoneNotifications } from "./iphone-notifications";
import { AliasMailboxEditor, MailboxEditor } from "./mailbox-settings";
import { searchableSetting } from "./settings-catalog";

function BackToAccounts({ to = "Accounts", item }: { to?: string; item?: string }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      className="-ml-2.5"
      onClick={() =>
        void navigate(
          item
            ? { to: "/settings/$pane/$item", params: { pane: "accounts", item } }
            : { to: "/settings/$pane", params: { pane: "accounts" } },
        )
      }
    >
      <ArrowLeftIcon />
      {to}
    </Button>
  );
}

export function AliasPage({ entry }: { entry: AliasMailboxEntry }) {
  const navigate = useNavigate();
  const enabled = useAccountServices(entry.parent);
  if (!enabled.mail) return <AccountPage account={entry.parent} />;
  return (
    <SettingsPageContainer className="space-y-8">
      <div className="px-[17px]">
        <BackToAccounts to={entry.parent.email} item={entry.parent.id} />
      </div>
      <AliasMailboxEditor
        entry={entry}
        onStop={() =>
          void navigate({
            to: "/settings/$pane/$item",
            params: { pane: "accounts", item: entry.parent.id },
            replace: true,
          })
        }
      />
    </SettingsPageContainer>
  );
}

function SignInAgainButton({ account, label }: { account: MailAccount; label: string }) {
  const signIn = useConnectionSignIn();
  if (signIn.isPending) return <CancelSignIn cancel={signIn.cancel} />;
  return (
    <Button
      size="sm"
      variant="primary"
      onClick={() =>
        void signIn.mutateAsync({ account }).catch((err: unknown) => {
          toast.error(`Couldn't sign in to ${account.email}`, {
            description: err instanceof Error ? err.message : String(err),
          });
        })
      }
    >
      {label}
    </Button>
  );
}

export function AccountPage({ account }: { account: MailAccount }) {
  const enabled = useAccountServices(account);
  const offered = useOfferedServices();
  const removeAccount = useDisconnectAccount();
  const navigate = useNavigate();
  const sync = useSyncStatus(enabled.mail ? account.id : null) ?? undefined;
  const status = accountStatus(account, sync);
  const requiresSignIn = needsSignIn(account, sync);
  const canSignIn = signsInWithPassword(account) ? offered.includes("mail") : offered.length > 0;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncNow = () => {
    setSyncing(true);
    void mailApi
      .syncAccount(account.id)
      .catch(() => {})
      .finally(() => setTimeout(() => setSyncing(false), 700));
  };
  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <BackToAccounts />
        <header className="flex items-center gap-4">
          <AccountAvatar account={account} size="lg" />
          <div className="min-w-0 flex-1">
            <h1
              data-slot="settings-page-title"
              className="flex items-center gap-2 text-2xl font-medium leading-7 tracking-[-0.01em] text-foreground"
            >
              <ProviderMark account={account} />
              <span className="truncate">{account.email}</span>
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Your {mailServerName(account)} sign-in, and what Otter uses from it.
            </p>
          </div>
        </header>
      </div>
      <SettingsSection title="Sign-in">
        <SettingsRow
          id={searchableSetting("mailbox-status").id}
          title="Status"
          description={
            enabled.mail ? <StatusText status={status} /> : <SignInState account={account} />
          }
          control={
            !canSignIn ? null : requiresSignIn && signsInWithPassword(account) ? (
              <ImapPasswordForm account={account} />
            ) : requiresSignIn ? (
              <SignInAgainButton account={account} label="Sign in" />
            ) : (
              <div className="flex items-center gap-2">
                {/* Failing for another reason: signing in again is still worth a try. */}
                {sync?.error && !signsInWithPassword(account) ? (
                  <SignInAgainButton account={account} label="Sign in again" />
                ) : null}
                {enabled.mail ? (
                  <Button size="sm" disabled={syncing || sync?.syncing} onClick={syncNow}>
                    <RotateCwIcon
                      className={cn("size-3.5", (syncing || sync?.syncing) && "animate-spin")}
                    />
                    Sync now
                  </Button>
                ) : null}
              </div>
            )
          }
        />
      </SettingsSection>

      <AccountServices account={account} enabled={enabled} />
      {enabled.mail ? <MailboxEditor account={account} /> : null}
      {offered.includes("mail") && grantsService(account, "mail") ? (
        <IPhoneNotifications account={account} />
      ) : null}

      <SettingsSection title="Remove">
        <SettingsRow
          {...searchableSetting("remove-mailbox")}
          description={`Stops syncing and deletes the local copy. Nothing is deleted from ${mailServerName(account)}.`}
          control={
            <Button size="sm" variant="destructive" onClick={() => setConfirmRemove(true)}>
              Remove…
            </Button>
          }
        />
      </SettingsSection>

      <Dialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${account.email}?`}
        confirmLabel={removeAccount.isPending ? "Removing…" : "Remove account"}
        confirmVariant="primary"
        onConfirm={() => {
          if (removeAccount.isPending) return;
          void removeAccount.mutateAsync(account).then(
            () => {
              setConfirmRemove(false);
              void navigate({ to: "/settings/$pane", params: { pane: "accounts" } });
            },
            (error: unknown) =>
              toast.error(`Couldn't remove ${account.email}`, {
                description: error instanceof Error ? error.message : String(error),
              }),
          );
        }}
      >
        <Text variant="small">
          Otter stops syncing {account.email} and deletes its local copy. Nothing is deleted from{" "}
          {mailServerName(account)}. You can add the account again any time.
        </Text>
      </Dialog>
    </SettingsPageContainer>
  );
}
