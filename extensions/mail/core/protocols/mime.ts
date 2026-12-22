import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import PostalMime from "postal-mime";
import { utf8Encode } from "@otter/shared/bytes";

export interface ParsedAttachment {
  filename: string | null;
  mimeType: string;
  /** Without angle brackets, as `cid:` URLs in the HTML refer to it. */
  contentId: string | null;
  disposition: "attachment" | "inline" | null;
  bytes: Uint8Array;
}

export interface ParsedMessage {
  html: string | null;
  text: string | null;
  attachments: ParsedAttachment[];
  /** Every header in order, names lower-cased, values as sent (encoded words and all). */
  headers: { name: string; value: string }[];
}

export const parseMessage = Effect.fnUntraced(function* (
  source: Uint8Array | string,
): Effect.fn.Return<ParsedMessage, Error> {
  const email = yield* attempt(() =>
    PostalMime.parse(source, { attachmentEncoding: "arraybuffer" }),
  );
  return {
    html: email.html ?? null,
    text: email.text ?? null,
    attachments: email.attachments.map((attachment) => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      contentId: attachment.contentId?.replace(/^<|>$/g, "") || null,
      disposition:
        attachment.disposition === "attachment"
          ? "attachment"
          : attachment.disposition === "inline"
            ? "inline"
            : null,
      bytes:
        typeof attachment.content === "string"
          ? utf8Encode(attachment.content)
          : new Uint8Array(attachment.content),
    })),
    headers: email.headers.map((header) => ({ name: header.key, value: header.value })),
  };
});
