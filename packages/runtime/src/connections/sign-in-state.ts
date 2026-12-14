import type { MailAccount } from "@otter/contracts/mail-model";
import { platform } from "../platform.ts";
import { providerKindOf, sharedMailbox } from "./account-store.ts";
import { hasImapPassword } from "./imap-passwords.ts";

export function isSignedIn(account: MailAccount | string) {
  const id = typeof account === "string" ? account : account.id;
  const kind = typeof account === "string" ? providerKindOf(account) : account.provider;
  if (kind === "imap") return hasImapPassword(id);
  if (kind === "outlook")
    return platform().microsoft?.isSignedIn(sharedMailbox(id)?.sharedVia ?? id) ?? false;
  return platform().google.isSignedIn(id);
}
