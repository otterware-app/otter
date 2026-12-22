import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import { toBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import type { ChatAttachment } from "@otter/contracts/agent-provider";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

export const ATTACHMENTS_DIR = "assistant-attachments";

function limitFor(mime: string): number {
  return mime.startsWith("image/") ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
}

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

const DOCUMENT_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".eml": "message/rfc822",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function mimeFor(name: string, fallback?: string): string {
  const ext = /\.[^./]+$/.exec(name)?.[0].toLowerCase() ?? "";
  return IMAGE_TYPES[ext] ?? DOCUMENT_TYPES[ext] ?? (fallback || "application/octet-stream");
}

function safeName(name: string): string {
  const base = name.replace(/[^\w.\- ()]+/g, "_").slice(-120);
  return base || "attachment";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fileName = (id: string, name: string) => `${id}-${safeName(name)}`;

/**
 * Where the staged copy of an attachment this device sent is, for the app's own views to load
 * (a `file:` URL), while it keeps it; null on another device, once it's gone, or where files
 * have no URL.
 */
export const stagedAttachmentUri = Effect.fnUntraced(function* (
  id: string,
  name: string,
): Effect.fn.Return<string | null, Error> {
  const { files } = platform();
  if (!files.uri || !UUID.test(id)) return null;
  const file = fileName(id, name);
  const kept = (yield* attempt(() => files.list(ATTACHMENTS_DIR))).some(
    (info) => info.name === file,
  );
  return kept ? yield* evaluate(() => files.uri!(`${ATTACHMENTS_DIR}/${file}`)) : null;
});

export const stageAttachment = Effect.fnUntraced(function* (
  name: string,
  mime: string,
  bytes: Uint8Array,
): Effect.fn.Return<ChatAttachment, Error> {
  const type = mimeFor(name, mime);
  if (bytes.byteLength === 0)
    return yield* Effect.fail(new UserError(`'${name}' is empty or could not be read.`));
  if (bytes.byteLength > limitFor(type)) {
    return yield* Effect.fail(
      new UserError(`'${name}' exceeds the ${limitFor(type) / 1024 / 1024} MB attachment limit.`),
    );
  }
  const id = crypto.randomUUID();
  const file = `${ATTACHMENTS_DIR}/${fileName(id, name)}`;
  yield* attempt(() => platform().files.write(file, bytes)).pipe(Effect.uninterruptible);
  return {
    id,
    name,
    mime: type,
    size: bytes.byteLength,
    path: file,
    kind: type.startsWith("image/") ? "image" : "file",
  };
});

export class TurnRefused extends Data.TaggedError("TurnRefused")<{ error: UserError }> {
  constructor(message: string, reported?: string) {
    super({ error: new UserError(message, reported) });
  }
}

export const readAttachment = Effect.fnUntraced(function* (attachment: ChatAttachment) {
  const bytes = yield* attempt(() => platform().files.read(attachment.path)).pipe(
    Effect.mapError(
      () =>
        new TurnRefused(`Couldn't read '${attachment.name}'.`, "Couldn't read a chat attachment."),
    ),
  );
  if (!bytes)
    return yield* Effect.fail(new TurnRefused(`'${attachment.name}' is no longer attached.`));
  return bytes;
});
export const dataUrl = (attachment: ChatAttachment) =>
  Effect.flatMap(readAttachment(attachment), (bytes) =>
    evaluate(() => `data:${attachment.mime};base64,${toBase64(bytes)}`),
  );
