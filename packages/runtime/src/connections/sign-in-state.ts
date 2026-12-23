import type { MailAccount } from "@otter/contracts/mail-model";
import { currentService } from "../scope.ts";
import { GoogleSignIn, MicrosoftSignIn } from "../services.ts";
import { providerKindOf, sharedMailbox } from "./account-store.ts";
import { hasImapPassword } from "./imap-passwords.ts";

export function isSignedIn(account: MailAccount | string) {
  const id = typeof account === "string" ? account : account.id;
  const kind = typeof account === "string" ? providerKindOf(account) : account.provider;
  if (kind === "imap") return hasImapPassword(id);
  if (kind === "outlook")
    return currentService(MicrosoftSignIn)?.isSignedIn(sharedMailbox(id)?.sharedVia ?? id) ?? false;
  return currentService(GoogleSignIn).isSignedIn(id);
}
