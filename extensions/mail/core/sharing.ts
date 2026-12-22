import { undisturbed } from "@otter/runtime/sql-client";
import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import { isAccountId } from "@otter/runtime/connections/account-store";
import { UserError } from "@otter/runtime/logger";
import { runs } from "@otter/runtime/modules";
import { captureMailActivity } from "./activity.ts";
import { getAttachmentBytes } from "./storage/attachment-cache.ts";
import { getMessageDetail, getMessageSubject } from "./storage/reading.ts";

type Selection = { accountId: string; messageId: string };

function unavailable() {
  return new UserError("This email is no longer available. Reopen it and try again.");
}

function mailbox(accountId: string) {
  const active = runs("mail") && isAccountId(accountId) && captureMailActivity(accountId);
  if (!active) throw unavailable();
  return active;
}

export const selectedSubject = ({ accountId, messageId }: Selection) =>
  undisturbed(
    Effect.gen(function* () {
      yield* evaluate(() => mailbox(accountId));
      const subject = yield* getMessageSubject(accountId, messageId);
      if (subject === undefined) return yield* Effect.fail(unavailable());
      return subject;
    }),
  );

export const selectedMessageLink = (selection: Selection): Effect.Effect<string, Error> =>
  selectedSubject(selection).pipe(
    Effect.map(() => {
      const { accountId, messageId } = selection;
      // This address also opens in versions installed before the /mail route.
      return `https://mail.otterware.app/${encodeURIComponent(accountId)}/INBOX/${encodeURIComponent(messageId)}`;
    }),
  );

// Capture the mailbox before the destination service checks its own permissions.
export function selectMailFile({
  accountId,
  messageId,
  attachmentId,
}: Selection & { attachmentId?: string }) {
  const owner = mailbox(accountId);
  return Effect.gen(function* () {
    const message = yield* undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        return yield* getMessageDetail(accountId, messageId);
      }),
    );
    if (!message) return yield* Effect.fail(unavailable());
    const { subject, bodyHtml, bodyText } = message;
    if (attachmentId === undefined) return { subject, bodyHtml, bodyText };
    const part = message.attachments.find((item) => item.id === attachmentId);
    if (!part || !attachmentId)
      return yield* Effect.fail(new UserError("That attachment isn't on this email."));
    const bytes = yield* getAttachmentBytes(accountId, messageId, attachmentId);
    yield* evaluate(owner.assertActive);
    return {
      subject,
      attachment: {
        filename: part.filename || "attachment",
        mimeType: part.mimeType || "application/octet-stream",
        bytes,
      },
    };
  });
}

export const selectedAttachmentBytes = (selection: Selection & { attachmentId: string }) =>
  Effect.gen(function* () {
    const { attachment } = yield* Effect.flatten(evaluate(() => selectMailFile(selection)));
    if (!attachment) return yield* Effect.fail(unavailable());
    return attachment.bytes;
  });
