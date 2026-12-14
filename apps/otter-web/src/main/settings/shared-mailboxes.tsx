import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import type { MailAccount } from "@otter/contracts/mail-model";
import { useSharedMailbox, useSharedFolders } from "@otter/extension-mail/client/shared-mailboxes";
import { useAccounts } from "@otter/extension-mail/client/hooks";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import { Field } from "@otter/ui/components/field";
import { SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { setMailboxOn } from "../mailboxes";

export function SharedMailboxes({ account }: { account: MailAccount }) {
  const [open, setOpen] = useState(false);
  const added = useAccounts().data?.filter((a) => a.sharedVia === account.id);
  const navigate = useNavigate();
  return (
    <SettingsSection
      title="Shared mailboxes"
      description="Use this Microsoft 365 account to open another mailbox on this device."
    >
      {added?.map((mailbox) => (
        <SettingsRow
          key={mailbox.id}
          title={mailbox.email}
          control={
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={`Open ${mailbox.email}`}
              onClick={() =>
                void navigate({
                  to: "/settings/$pane/$item",
                  params: { pane: "accounts", item: mailbox.id },
                })
              }
            >
              <ChevronRightIcon />
            </Button>
          }
        />
      ))}
      <SettingsRow
        title="Add shared mailbox"
        description="Requires Full Access. Exchange checks sending permission separately."
        control={
          <Button size="sm" onClick={() => setOpen(true)}>
            <PlusIcon />
            Add…
          </Button>
        }
      />
      {open && <SharedMailboxDialog account={account} close={() => setOpen(false)} />}
    </SettingsSection>
  );
}

function SharedMailboxDialog({ account, close }: { account: MailAccount; close: () => void }) {
  const { signIn, email, setEmail, results, busy, error, find, add } = useSharedMailbox(
    account,
    (added) => {
      setMailboxOn(added.email, true);
      toast.success(`Added ${added.email}`);
      close();
    },
  );
  return (
    <Dialog
      open
      title="Add shared mailbox"
      size="large"
      description={`Open a mailbox through ${account.email}. Microsoft may ask you to allow shared mail access.`}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      confirmDisabled={!!busy || !email.trim()}
      confirmLabel={busy === "add" ? "Adding…" : "Add mailbox"}
      onConfirm={add}
    >
      <div className="space-y-3">
        <Field label="Mailbox address">
          <Input
            type="email"
            placeholder="team@example.com"
            autoFocus
            disabled={!!busy}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        {results && (
          <div className="max-h-52 space-y-1 overflow-y-auto">
            {results.mailboxes.map((item) => (
              <Button
                key={item.userId}
                variant={email === item.email ? "outline" : "ghost-muted"}
                className="w-full justify-start"
                disabled={!!busy}
                onClick={() => setEmail(item.email)}
              >
                <span className="truncate">{item.name}</span>
                {item.name !== item.email && (
                  <span className="truncate text-muted-foreground">{item.email}</span>
                )}
              </Button>
            ))}
            {!results.mailboxes.length && (
              <p className="text-body text-muted-foreground">
                {results.pageToken
                  ? "No accessible mailboxes on this page."
                  : "No additional mailboxes found. You can still enter an address."}
              </p>
            )}
          </div>
        )}
        {signIn.isPending ? (
          <Button size="sm" onClick={() => void signIn.cancel()}>
            Cancel sign-in
          </Button>
        ) : (
          (!results || results.pageToken) && (
            <div className="flex items-center gap-3">
              <Button size="sm" disabled={!!busy} onClick={() => void find(results?.pageToken)}>
                {busy === "search" ? "Checking…" : results ? "Check next 20" : "Find mailboxes"}
              </Button>
              <p className="text-body text-muted-foreground">
                Checks access to 20 directory entries at a time. Requires permission to read basic
                profiles.
              </p>
            </div>
          )
        )}
        {error && (
          <p role="alert" className="text-body text-destructive-foreground">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function SharedFolders({ account }: { account: MailAccount }) {
  const { results, busy, change, paths, selected } = useSharedFolders(account, (description) =>
    toast.error("Couldn’t load shared folders", { description }),
  );
  return (
    <SettingsSection
      title="Shared folders"
      description="IMAP servers can share folders under your existing mailbox."
    >
      <SettingsRow
        title="Find shared folders"
        description={
          results && !paths.size ? "This server didn’t list any shared folders." : undefined
        }
        control={
          <Button size="sm" disabled={busy} onClick={() => void change()}>
            Find folders
          </Button>
        }
      />
      {[...paths].map((path) => (
        <SettingsRow
          key={path}
          title={path}
          control={
            results?.some((f) => f.path === path && f.included) && !selected.includes(path) ? (
              <span className="text-body text-muted-foreground">Already synced</span>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => void change(path)}>
                {selected.includes(path) ? "Stop syncing" : "Add folder"}
              </Button>
            )
          }
        />
      ))}
    </SettingsSection>
  );
}
