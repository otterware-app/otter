import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";

import type { MailProvider, OutgoingMail, SubmissionContext } from "./providers/provider.ts";
import type { MailboxSession } from "@otter/runtime/connections/session";
import { upsertMessages } from "./storage/mail-store.ts";

export const sendNew = (
  provider: MailProvider,
  accountId: string,
  mail: OutgoingMail,
  ...submission: [context?: SubmissionContext]
) => provider.send(accountId, mail, ...submission);

/** Once the provider accepts the message only sync can be retried. */
export const cacheSent = (provider: MailProvider, owner: MailboxSession, messageId?: string) => {
  const { accountId } = owner;
  return messageId && owner.current()
    ? provider.getSummaries(accountId, [messageId]).pipe(
        Effect.flatMap((rows) =>
          undisturbed(
            Effect.gen(function* () {
              if (owner.current()) yield* upsertMessages(accountId, rows, { counted: true });
            }),
          ),
        ),
        Effect.ignore,
      )
    : Effect.void;
};
