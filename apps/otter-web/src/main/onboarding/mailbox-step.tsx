import { CheckIcon, CloudIcon, LoaderIcon, ServerIcon } from "lucide-react";
import { useState } from "react";

import { getAccountDisplayName } from "@otter/client/account-style";
import { syncLabel, useAccountSync, useMailProviders } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { SettingsGroup } from "@otter/ui/components/settings";
import { cn } from "@otter/ui/lib/utils";

import { AccountPicture } from "@otter/extension-mail/ui/account-picture";
import { ImapAccountDialog, type ImapService } from "@otter/extension-mail/ui/add-mailbox";
import { GmailMark, MicrosoftMark } from "@otter/extension-mail/ui/provider-mark";
import { useOtterSignIn } from "../settings/otter-sign-in";
import { SignInLink } from "./sign-in-link";
import { StepHeader, SectionTitle, ChoiceCard } from "./step-controls";

export function MailboxStep({ accounts }: { accounts: MailAccount[] }) {
  const signIn = useOtterSignIn();
  const { pending } = signIn;
  const hasOutlook = useMailProviders().data?.outlook ?? false;
  const waitingFor = pending === "gmail" ? "Google" : pending === "outlook" ? "Microsoft" : null;
  const [imapOpen, setImapOpen] = useState<ImapService | null>(null);
  return (
    <>
      <StepHeader
        title={accounts.length > 0 ? "Your mail is connected" : "Connect your mail"}
        description="Otter talks to your mail provider directly and keeps a copy on this device. If you use an agent, the mail and calendar data its tools return are shared with that agent."
      />
      <div className={cn("grid gap-3", hasOutlook ? "grid-cols-3" : "grid-cols-2")}>
        <ChoiceCard
          icon={<GmailMark />}
          title="Gmail"
          description={
            pending === "gmail"
              ? "Finish signing in with Google…"
              : "Sign in with Google. Labels, categories and push included."
          }
          disabled={pending !== null}
          onClick={() => signIn.start("gmail")}
        />
        {hasOutlook ? (
          <ChoiceCard
            icon={<MicrosoftMark />}
            title="Outlook"
            description={
              pending === "outlook"
                ? "Finish signing in with Microsoft…"
                : "Sign in with Microsoft. Folders, categories, calendar and push included."
            }
            disabled={pending !== null}
            onClick={() => signIn.start("outlook")}
          />
        ) : null}
        <ChoiceCard
          icon={<CloudIcon />}
          title="iCloud"
          description="Your iCloud address, your own domain's too, with an app-specific password."
          disabled={pending !== null}
          onClick={() => setImapOpen("icloud")}
        />
        <ChoiceCard
          icon={<ServerIcon />}
          title="Other mail"
          description={
            hasOutlook
              ? "Fastmail, Yahoo or any IMAP server, found from your address."
              : "Fastmail, Outlook or any IMAP server, found from your address."
          }
          disabled={pending !== null}
          onClick={() => setImapOpen("other")}
        />
      </div>
      {waitingFor ? (
        <p className="mt-3 text-center text-body text-muted-foreground">
          <LoaderIcon className="mr-1.5 inline size-3.5 animate-spin align-[-2px]" />
          Waiting for {waitingFor}.{" "}
          <button
            type="button"
            className="cursor-pointer text-foreground underline-offset-2 hover:underline"
            onClick={signIn.cancel}
          >
            Cancel
          </button>
        </p>
      ) : null}

      {accounts.length > 0 ? (
        <div className="mt-8">
          <SectionTitle>Connected</SectionTitle>
          <SettingsGroup>
            {accounts.map((account) => (
              <ConnectedMailbox key={account.id} account={account} />
            ))}
          </SettingsGroup>
          <p className="mt-3 px-1 text-body text-muted-foreground">
            Add as many as you like: they show side by side, and together under All mailboxes.
          </p>
        </div>
      ) : null}
      {!accounts.length || pending === "otter" || pending === "mailbox" ? (
        <div className="mt-6 flex h-5 justify-center">
          <SignInLink signIn={signIn} />
        </div>
      ) : null}
      <ImapAccountDialog
        open={imapOpen !== null}
        service={imapOpen ?? undefined}
        onOpenChange={(open) => {
          if (!open) setImapOpen(null);
        }}
      />
    </>
  );
}

function ConnectedMailbox({ account }: { account: MailAccount }) {
  const status = useAccountSync(account.id);
  const busy = !!status && (status.syncing || status.download != null);
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <AccountPicture account={account} className="size-7 text-xs" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-foreground">{getAccountDisplayName(account)}</div>
        <div className="truncate text-body text-muted-foreground">{account.email}</div>
      </div>
      <span className="flex shrink-0 items-center gap-1.5 text-body tabular-nums text-muted-foreground">
        {status?.error ? (
          <span className="text-destructive">{status.error}</span>
        ) : busy ? (
          <>
            <LoaderIcon className="size-3.5 animate-spin" />
            {syncLabel(status)}
          </>
        ) : status ? (
          <>
            <CheckIcon className="size-3.5 text-success" />
            Ready
          </>
        ) : (
          "Connecting…"
        )}
      </span>
    </div>
  );
}
