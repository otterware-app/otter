import {
  GMAIL_CAPABILITIES,
  IMAP_CAPABILITIES,
  OUTLOOK_CAPABILITIES,
  type MailCapabilities,
} from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { broadcast } from "../events.ts";
import { mailboxSession, mailboxState } from "./session.ts";
import { runs } from "../modules.ts";
import { attempt, evaluate } from "../effects.ts";
import {
  captureMailbox,
  grantsService,
  imapHostOf,
  listAccounts,
  providerKindOf,
  sharedMailbox,
} from "./account-store.ts";
import { isSignedIn } from "./sign-in-state.ts";

const CAPABILITIES = {
  gmail: GMAIL_CAPABILITIES,
  imap: IMAP_CAPABILITIES,
  outlook: OUTLOOK_CAPABILITIES,
};
const sharedFolders = mailboxState(() => ({ supported: false }));

export function noteSharedFolders(accountId: string, supported: boolean) {
  const state = sharedFolders(mailboxSession(accountId));
  if (state.supported === supported) return;
  state.supported = supported;
  broadcast("gmail:accounts-changed");
}

const GMAIL_IMAP_HOSTS = new Set(["imap.gmail.com", "imap.googlemail.com"]);

/** What the provider can do for the account, less a calendar its sign-in wasn't granted. */
export function capabilitiesOf(account: MailAccount | string): MailCapabilities {
  const capabilities = providerCapabilitiesOf(account);
  if (typeof account === "string" ? sharedMailbox(account) : account.sharedVia)
    return {
      ...capabilities,
      sharing: undefined,
      calendar: false,
      relayPush: false,
      labelColors: false,
    };
  if (
    capabilities.sharing === "mailboxes" &&
    /@(?:hotmail|outlook|live|msn)\.com$/i.test(
      typeof account === "string" ? account : account.email,
    )
  )
    return { ...capabilities, sharing: undefined, calendar: grantsService(account, "calendar") };
  return capabilities.calendar && !grantsService(account, "calendar")
    ? { ...capabilities, calendar: false }
    : capabilities;
}

/** What the provider can do, whatever its sign-in was granted. */
function providerCapabilitiesOf(account: MailAccount | string): MailCapabilities {
  const kind =
    typeof account === "string" ? providerKindOf(account) : (account.provider ?? "gmail");
  const id = typeof account === "string" ? account : account.id;
  const capabilities =
    kind === "imap" && sharedFolders(mailboxSession(id)).supported
      ? { ...IMAP_CAPABILITIES, sharing: "folders" as const }
      : CAPABILITIES[kind];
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
    ...(account.sharedVia && !grantsService(account, "mail") && { services: [] }),
    capabilities: capabilitiesOf(account),
    ...(isSignedIn(account) ? {} : { signedOut: true }),
  }));
});
