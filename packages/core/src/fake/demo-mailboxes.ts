import * as Effect from "effect/Effect";
import { parseDemoMailboxes, type DemoMailbox } from "@otter/contracts/demo";

import { broadcast } from "../runtime/events.ts";
import { logger } from "../runtime/logger.ts";
import { platform } from "../runtime/platform.ts";
import { addImapAccount } from "../mail/operations/imap-accounts.ts";
import { saveOutlookAccount } from "../mail/operations/outlook-accounts.ts";
import * as accountStore from "../mail/accounts/account-store.ts";
import { accountAdded } from "../identity/linked-accounts.ts";
import * as mailSync from "../mail/sync/mail-sync.ts";
import { refreshSignatures } from "../mail/accounts/signatures.ts";

async function addDemoMailbox(mailbox: DemoMailbox): Promise<void> {
  if (mailbox.provider === "imap") {
    await Effect.runPromise(
      addImapAccount({
        email: mailbox.email,
        password: mailbox.password,
        imap: {
          username: mailbox.username ?? mailbox.email,
          imap: mailbox.imap,
          smtp: mailbox.smtp,
        },
      }),
    );
    return;
  }
  if (mailbox.provider === "outlook") {
    const addDemoAccount = platform().microsoft?.addDemoAccount;
    if (!addDemoAccount) throw new Error("This app can't add a demo Outlook mailbox.");
    await Effect.runPromise(saveOutlookAccount(await addDemoAccount(mailbox)));
    return;
  }
  const addDemoAccount = platform().google.addDemoAccount;
  if (!addDemoAccount) throw new Error("This app can't add a demo Gmail mailbox.");
  const account = await addDemoAccount(mailbox);
  mailSync.syncAccount(account.id, { force: true });
  await Effect.runPromise(accountAdded(account));
  void refreshSignatures();
  broadcast("gmail:accounts-changed");
}

export async function addDemoMailboxes(json: string): Promise<void> {
  const mailboxes = parseDemoMailboxes(json);
  const here = new Set((await accountStore.listAccounts()).map((account) => account.id));
  await Promise.all(
    mailboxes
      .filter((mailbox) => !here.has(mailbox.email.toLowerCase()))
      .map(async (mailbox) => {
        try {
          await addDemoMailbox(mailbox);
          logger.info("demo", `Added ${mailbox.email}`);
        } catch (err) {
          logger.warn("demo", `Couldn't add ${mailbox.email}: ${String(err)}`);
        }
      }),
  );
}
