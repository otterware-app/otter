import {
  GMAIL_CAPABILITIES,
  IMAP_CAPABILITIES,
  OUTLOOK_CAPABILITIES,
  type MailCapabilities,
} from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { runs } from "../modules.ts";
import { attempt, evaluate } from "../effects.ts";
import {
  captureMailbox,
  grantsService,
  imapHostOf,
  listAccounts,
  providerKindOf,
} from "./account-store.ts";
import { isSignedIn } from "./sign-in-state.ts";

const CAPABILITIES = {
  gmail: GMAIL_CAPABILITIES,
  imap: IMAP_CAPABILITIES,
  outlook: OUTLOOK_CAPABILITIES,
};
const GMAIL_IMAP_HOSTS = new Set(["imap.gmail.com", "imap.googlemail.com"]);

/** What the provider can do for the account, less a calendar its sign-in wasn't granted. */
export function capabilitiesOf(account: MailAccount | string): MailCapabilities {
  const capabilities = providerCapabilitiesOf(account);
  return capabilities.calendar && !grantsService(account, "calendar")
    ? { ...capabilities, calendar: false }
    : capabilities;
}

/** What the provider can do, whatever its sign-in was granted. */
function providerCapabilitiesOf(account: MailAccount | string): MailCapabilities {
  const kind =
    typeof account === "string" ? providerKindOf(account) : (account.provider ?? "gmail");
  const capabilities = CAPABILITIES[kind];
  const host = typeof account === "string" ? imapHostOf(account) : account.imap?.imap.host;
  return host && GMAIL_IMAP_HOSTS.has(host.toLowerCase())
    ? { ...capabilities, archiveFolder: false, stars: true }
    : capabilities;
}

export const accountViews = Effect.fn("Connections.accountViews")(function* () {
  if (!runs("mail") && !runs("calendar")) return [];
  const owner = captureMailbox();
  const accounts = yield* attempt(listAccounts);
  yield* evaluate(owner.assertActive);
  return accounts.map((account) => ({
    ...account,
    capabilities: capabilitiesOf(account),
    ...(isSignedIn(account) ? {} : { signedOut: true }),
  }));
});
