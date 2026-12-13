import type { MailOperations } from "@otter/contracts/mail-operations";
import type { Operations } from "../../runtime/effects.ts";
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
  ...delivery,
  ...searchOperations,
};
