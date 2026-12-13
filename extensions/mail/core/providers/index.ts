/**
 * Which provider an account's mail comes from: `account.provider`, absent
 * meaning Gmail (accounts stored before IMAP).
 */

import type { MailProviderKind } from "@otter/contracts";

import { providerKindOf } from "@otter/runtime/connections/account-store";
import type { MailAccount } from "@otter/contracts/mail-model";
import { gmailProvider } from "./gmail/index.ts";
import { imapProvider } from "./imap/index.ts";
import { outlookProvider } from "./outlook/index.ts";
import type { MailProvider } from "./provider.ts";

const providers: Record<MailProviderKind, MailProvider | null> = {
  gmail: gmailProvider,
  imap: imapProvider,
  outlook: outlookProvider,
};

const UNAVAILABLE = "This kind of mailbox isn't available in this app.";

/** The account's provider; null when this build can't reach its kind of mailbox yet. */
export function findProvider(account: MailAccount | string): MailProvider | null {
  return providers[
    typeof account === "string" ? providerKindOf(account) : (account.provider ?? "gmail")
  ];
}

export function providerFor(account: MailAccount | string): MailProvider {
  const provider = findProvider(account);
  if (!provider) throw new Error(UNAVAILABLE);
  return provider;
}

export { capabilitiesOf } from "@otter/runtime/connections/account-view";
export { isSignedIn } from "@otter/runtime/connections/sign-in-state";

/** Why it can't, for the status line. */
export function signedOutMessage(account: MailAccount | string): string {
  return findProvider(account)?.signedOutMessage ?? UNAVAILABLE;
}
