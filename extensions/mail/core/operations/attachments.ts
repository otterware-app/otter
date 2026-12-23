import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { fromBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { UserFiles } from "@otter/runtime/interactions";
import {
  getAttachmentBytes,
  getAttachmentData,
  saveAttachment,
} from "../storage/attachment-cache.ts";
import { proxyRemoteImage } from "../image-proxy.ts";
import { pickComposeAttachments } from "../outgoing.ts";
import { asNumber, requiredMailbox, requiredString } from "./input.ts";

/** Why the OS couldn't open a file names its path: the user sees it, reports don't. */
const openUserFile = Effect.fnUntraced(function* (name: string, bytes: Uint8Array) {
  const files = yield* UserFiles;
  yield* files
    .open(name, bytes)
    .pipe(Effect.mapError((error) => new UserError(error.message, "Couldn't open an attachment.")));
});

const attachmentOf = Effect.fnUntraced(function* (p?: {
  accountId?: unknown;
  messageId?: unknown;
  attachmentId?: unknown;
}) {
  return [
    yield* requiredMailbox(p?.accountId),
    yield* requiredString(p?.messageId, "messageId"),
    yield* requiredString(p?.attachmentId, "attachmentId"),
  ] as const;
});

export const attachments = {
  pickAttachments: (p) => pickComposeAttachments(asNumber(p?.existingBytes) ?? 0),

  getAttachmentData: (p) =>
    Effect.gen(function* () {
      const file = yield* attachmentOf(p);
      return yield* getAttachmentData(...file);
    }),

  openAttachment: (p) =>
    Effect.gen(function* () {
      const file = yield* attachmentOf(p);
      const filename = yield* requiredString(p?.filename, "filename");
      const bytes = yield* getAttachmentBytes(...file);
      yield* openUserFile(filename, bytes);
      return { ok: true };
    }),

  openComposeAttachment: (p) =>
    Effect.gen(function* () {
      const name = yield* requiredString(p?.name, "name");
      const base64 = yield* requiredString(p?.base64, "base64");
      yield* openUserFile(name, yield* evaluate(() => fromBase64(base64)));
      return { ok: true };
    }),

  proxyImage: (p) =>
    requiredString(p?.url, "url").pipe(
      Effect.flatMap(proxyRemoteImage),
      Effect.catch(() => Effect.succeed({ dataUrl: null })),
    ),

  getAttachment: (p) =>
    Effect.gen(function* () {
      const file = yield* attachmentOf(p);
      const filename = yield* requiredString(p?.filename, "filename");
      return yield* saveAttachment(...file, filename);
    }),
} satisfies Partial<Operations<MailOperations>>;
