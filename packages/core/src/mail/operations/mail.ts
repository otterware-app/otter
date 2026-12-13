import { mailboxPrincipal } from "@otter/contracts/mail";
import type { MailOperations, SendMessageParams } from "@otter/contracts/mail-operations";
import * as Effect from "effect/Effect";
import { activeAccountDataId, AccountChanged } from "../../runtime/account-copy.ts";
import { evaluate, type Operations } from "../../runtime/effects.ts";
import { UserError } from "../../runtime/logger.ts";
import { assertMailboxActive, imapSettingsOf } from "../accounts/account-store.ts";
import { accounts } from "./accounts.ts";
import { labels } from "./labels.ts";
import { inbox } from "./inbox.ts";
import { reading } from "./reading.ts";
import { changes } from "./changes.ts";
import { drafts } from "./drafts.ts";
import { attachments } from "./attachments.ts";
import { schedule } from "./schedule.ts";
import { imapAccountsOperations } from "./imap-accounts.ts";
import { outlookAccountsOperations } from "./outlook-accounts.ts";
import { unsubscribeOperations } from "./unsubscribe.ts";
import { delivery } from "./send.ts";
import { searchOperations } from "./search.ts";

type ComposerRequest = Pick<SendMessageParams, "accountId" | "owner" | "principal">;

// Close-time autosaves and undo timers can outlive a login or a mailbox change.
function composerWrite<P extends ComposerRequest, A>(
  write: (params: P) => Effect.Effect<A, Error>,
) {
  return (params: P) =>
    Effect.gen(function* () {
      yield* evaluate(() => {
        if (params?.owner !== undefined && params.owner !== (activeAccountDataId() ?? null))
          throw new AccountChanged();
        const id = params?.accountId;
        if (id) assertMailboxActive(id);
        if (
          params?.principal !== undefined &&
          params.principal !== mailboxPrincipal({ id, imap: imapSettingsOf(id) })
        )
          throw new UserError("The mailbox changed. Reconnect the original mailbox to continue.");
      });
      return yield* write(params);
    });
}

export const mail: Operations<MailOperations> = {
  ...accounts,
  ...labels,
  ...inbox,
  ...reading,
  ...changes,
  ...drafts,
  ...attachments,
  ...schedule,
  ...imapAccountsOperations,
  ...outlookAccountsOperations,
  ...unsubscribeOperations,
  saveDraft: composerWrite(drafts.saveDraft),
  deleteDraft: composerWrite(drafts.deleteDraft),
  sendMessage: composerWrite(delivery.sendMessage),
  scheduleMessage: composerWrite(delivery.scheduleMessage),
  ...searchOperations,
};
