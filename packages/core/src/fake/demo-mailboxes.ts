import * as Effect from "effect/Effect";
import { parseDemoMailboxes, type DemoMailbox } from "@otter/contracts/demo";

import { broadcast } from "@otter/runtime/events";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import { addImapAccount } from "@otter/extension-mail/core/operations/imap-accounts";
import { saveOutlookAccount } from "@otter/runtime/connections/accounts";
import * as accountStore from "@otter/runtime/connections/account-store";
import { accountAdded } from "@otter/runtime/connections/linked-accounts";
import * as mailSync from "@otter/extension-mail/core/sync/mail-sync";
import { refreshSignatures } from "@otter/extension-mail/core/accounts/signatures";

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
  void Effect.runPromise(refreshSignatures());
  broadcast("gmail:accounts-changed");
}

export async function addDemoMailboxes(json: string): Promise<void> {
  const mailboxes = parseDemoMailboxes(json);
  const here = new Set(
    (await Effect.runPromise(accountStore.listAccounts())).map((account) => account.id),
  );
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
