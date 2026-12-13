import * as Effect from "effect/Effect";
import { attempt, evaluate, selectMailFile, utf8Encode } from "@otter/core/extension-kit";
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
  if (!input.title.trim()) return yield* Effect.fail(new Error("Give it a title."));
  const read = yield* evaluate(() => selectMailFile(input));
  const auth = yield* attempt(() => reachable(input.folderId));
  const message = yield* attempt(read);
  let file: LocalFile;
  if (message.attachment) {
    const { filename, mimeType, bytes } = message.attachment;
    file = { path: safeName(filename) || "attachment", contentType: mimeType, bytes };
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
