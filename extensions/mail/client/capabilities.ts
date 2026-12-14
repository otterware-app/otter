import { GMAIL_CAPABILITIES, type MailCapabilities } from "@otter/contracts";
import { useAccounts } from "./hooks.ts";
import type { MailAccount } from "./types.ts";

/**
 * What a mailbox can do (Gmail's categories, several labels per message, …).
 * The UI hides what a mailbox can't do from these, the way it gates Mac-only
 * UI on `features`, and never from the provider itself. Accounts listed
 * before capabilities existed are Gmail.
 */
export function capabilitiesOf(account: MailAccount | null | undefined): MailCapabilities {
  return account?.capabilities ?? GMAIL_CAPABILITIES;
}

export function useCapabilities(accountId: string | null | undefined): MailCapabilities {
  const accounts = useAccounts().data;
  return capabilitiesOf(accounts?.find((a) => a.id === accountId));
}

export { grantsService } from "@otter/contracts";

/** Signing in again asks for what the sign-in has, so it never adds or drops a service. */
export const signInAgain = (account: MailAccount) => ({
  email: account.sharedVia ?? account.email,
  services: account.sharedVia ? undefined : account.services,
});

export function signsInWithPassword(account: MailAccount): boolean {
  return account.imap != null;
}

export function signInProvider(account: MailAccount): "gmail" | "outlook" {
  return account.provider === "outlook" ? "outlook" : "gmail";
}

export function signInName(account: MailAccount): string {
  return signInProvider(account) === "outlook" ? "Microsoft" : "Google";
}

/** On Apple's mail server, as Add mailbox › iCloud sets it up. */
export function isICloud(account: Pick<MailAccount, "imap">): boolean {
  return account.imap?.imap.host.toLowerCase() === "imap.mail.me.com";
}

export function mailServerName(account: MailAccount): string {
  if (isICloud(account)) return "iCloud";
  if (account.imap) return account.imap.imap.host;
  return account.provider === "outlook" ? "Outlook" : "Gmail";
}
