import * as Effect from "effect/Effect";
import {
  attempt,
  evaluate,
  cachedMessage,
  fromBase64,
  getAttachmentData,
  utf8Encode,
} from "@otter/core/extension-kit";
import { reachable } from "./folders.ts";
import { type LocalFile, publishFile } from "./upload.ts";
import { safeName, emailPage } from "./names.ts";

export type PublishInput = {
  folderId: string;
  accountId: string;
  messageId: string;
  attachmentId?: string;
  title: string;
};

export const publish = Effect.fn("Drive.publish")(function* (input: PublishInput) {
  const auth = yield* attempt(() => reachable(input.folderId));
  if (!input.title.trim()) return yield* Effect.fail(new Error("Give it a title."));
  const message = yield* evaluate(() => cachedMessage(input.accountId, input.messageId));
  if (!message) return yield* Effect.fail(new Error("Open the email again and retry."));
  let file: LocalFile;
  if (input.attachmentId) {
    const part = message.attachments.find((a) => a.id === input.attachmentId);
    if (!part) return yield* Effect.fail(new Error("That attachment isn't on this email."));
    const { base64 } = yield* attempt(() =>
      getAttachmentData(input.accountId, input.messageId, part.id),
    );
    file = {
      path: safeName(part.filename) || "attachment",
      contentType: part.mimeType || "application/octet-stream",
      bytes: yield* evaluate(() => fromBase64(base64)),
    };
  } else {
    file = {
      path: "index.html",
      contentType: "text/html",
      bytes: utf8Encode(emailPage(message.subject, message.bodyHtml, message.bodyText)),
    };
  }
  return yield* publishFile(auth, input.folderId, file, {
    title: input.title,
    description: `From “${message.subject}”`,
  });
});
