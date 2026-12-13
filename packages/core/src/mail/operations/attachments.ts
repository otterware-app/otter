import * as Effect from "effect/Effect";
import { attempt, RequestOrigin, type Operations } from "../../runtime/effects.ts";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { fromBase64 } from "../../runtime/bytes.ts";
import { UserError } from "../../runtime/logger.ts";
import { interactionsFor, type Platform } from "../../runtime/platform.ts";
import { attachmentBytes } from "../queries.ts";
import { getAttachmentData, saveAttachment } from "../storage/attachment-cache.ts";
import { proxyRemoteImage } from "../image-proxy.ts";
import { pickComposeAttachments } from "../outgoing.ts";
import { asNumber, assertString, requiredString } from "./input.ts";

/** Why the OS couldn't open a file names its path: the user sees it, reports don't. */
async function openUserFile(
  files: Platform["userFiles"],
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    await files.open(name, bytes);
  } catch (error) {
    throw new UserError(
      error instanceof Error ? error.message : String(error),
      "Couldn't open an attachment.",
    );
  }
}

const filesForCall = Effect.map(RequestOrigin, (origin) => interactionsFor(origin).userFiles);

export const attachments = {
  pickAttachments: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const existingBytes = asNumber(p?.existingBytes) ?? 0;
      return yield* attempt(() => pickComposeAttachments(existingBytes, files));
    }),

  getAttachmentData: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const attachmentId = yield* requiredString(p?.attachmentId, "attachmentId");
      return yield* attempt(() => getAttachmentData(accountId, messageId, attachmentId));
    }),

  openAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const attachmentId = yield* requiredString(p?.attachmentId, "attachmentId");
      const filename = yield* requiredString(p?.filename, "filename");
      const bytes = yield* attachmentBytes(accountId, messageId, attachmentId);
      yield* attempt(() => openUserFile(files, filename, bytes));
      return { ok: true };
    }),

  openComposeAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const name = yield* requiredString(p?.name, "name");
      const base64 = yield* requiredString(p?.base64, "base64");
      yield* attempt(() => openUserFile(files, name, fromBase64(base64)));
      return { ok: true };
    }),

  proxyImage: (p) =>
    attempt(() => proxyRemoteImage(assertString(p?.url, "url"))).pipe(
      Effect.catch(() => Effect.succeed({ dataUrl: null })),
    ),

  getAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const accountId = yield* requiredString(p?.accountId, "accountId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const attachmentId = yield* requiredString(p?.attachmentId, "attachmentId");
      const filename = yield* requiredString(p?.filename, "filename");
      return yield* attempt(() =>
        saveAttachment(accountId, messageId, attachmentId, filename, files),
      );
    }),
} satisfies Partial<Operations<MailOperations>>;
