import * as Effect from "effect/Effect";
import { parseDemoMailboxes, type DemoMailbox } from "@otter/contracts/demo";

import { broadcast } from "@otter/runtime/events";
import { logger } from "@otter/runtime/logger";
import { Google, Microsoft } from "@otter/runtime/services";
import { background } from "@otter/runtime/background";
import { evaluate } from "@otter/runtime/effects";
import { OperationFailed } from "@otter/contracts/failures";
import { addImapAccount } from "@otter/extension-mail/core/operations/imap-accounts";
import { saveOutlookAccount } from "@otter/runtime/connections/accounts";
import * as accountStore from "@otter/runtime/connections/account-store";
import { accountAdded } from "@otter/runtime/connections/linked-accounts";
import * as mailSync from "@otter/extension-mail/core/sync/mail-sync";
import { refreshSignatures } from "@otter/extension-mail/core/accounts/signatures";

const addDemoMailbox = Effect.fnUntraced(function* (mailbox: DemoMailbox) {
  if (mailbox.provider === "imap") {
    yield* addImapAccount({
      email: mailbox.email,
      password: mailbox.password,
      imap: {
        username: mailbox.username ?? mailbox.email,
        imap: mailbox.imap,
        smtp: mailbox.smtp,
      },
    });
    return;
  }
  if (mailbox.provider === "outlook") {
    const addDemoAccount = (yield* Microsoft)?.addDemoAccount;
    if (!addDemoAccount)
      return yield* new OperationFailed({ message: "This app can't add a demo Outlook mailbox." });
    yield* saveOutlookAccount(yield* addDemoAccount(mailbox));
    return;
  }
  const addDemoAccount = (yield* Google).addDemoAccount;
  if (!addDemoAccount)
    return yield* new OperationFailed({ message: "This app can't add a demo Gmail mailbox." });
  const account = yield* addDemoAccount(mailbox);
  yield* mailSync.syncAccount(account.id, { force: true });
  yield* accountAdded(account);
  yield* background("Mail.signatures", refreshSignatures());
  broadcast("gmail:accounts-changed");
});

export const addDemoMailboxes = Effect.fnUntraced(function* (json: string) {
  const mailboxes = yield* evaluate(() => parseDemoMailboxes(json));
  const here = new Set((yield* accountStore.listAccounts()).map((account) => account.id));
  yield* Effect.forEach(
    mailboxes.filter((mailbox) => !here.has(mailbox.email.toLowerCase())),
    (mailbox) =>
      addDemoMailbox(mailbox).pipe(
        Effect.tap(() => Effect.sync(() => logger.info("demo", `Added ${mailbox.email}`))),
        Effect.catch((error) =>
          Effect.sync(() => logger.warn("demo", `Couldn't add ${mailbox.email}: ${String(error)}`)),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
});
