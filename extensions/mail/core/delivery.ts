import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import type { MailProvider, OutgoingMail, SubmissionContext } from "./providers/provider.ts";
import type { MailboxSession } from "@otter/runtime/connections/session";
import { upsertMessages } from "./storage/mail-store.ts";

export const sendNew = (
  provider: MailProvider,
  accountId: string,
  mail: OutgoingMail,
  ...submission: [context?: SubmissionContext]
) => attempt(() => provider.send(accountId, mail, ...submission));

/** Once the provider accepts the message only sync can be retried. */
export const cacheSent = (provider: MailProvider, owner: MailboxSession, messageId?: string) => {
  const { accountId } = owner;
  return messageId && owner.current()
    ? attempt(() => provider.getSummaries(accountId, [messageId])).pipe(
        Effect.flatMap((rows) =>
          evaluate(() => {
            if (owner.current()) upsertMessages(accountId, rows, { counted: true });
          }),
        ),
        Effect.ignore,
      )
    : Effect.void;
};
