import * as Effect from "effect/Effect";
import { attempt, evaluate, RequestOrigin, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { fromBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { interactionsFor, type Platform } from "@otter/runtime/platform";
import {
  getAttachmentBytes,
  getAttachmentData,
  saveAttachment,
} from "../storage/attachment-cache.ts";
import { proxyRemoteImage } from "../image-proxy.ts";
import { pickComposeAttachments } from "../outgoing.ts";
import { asNumber, requiredMailbox, requiredString } from "./input.ts";

/** Why the OS couldn't open a file names its path: the user sees it, reports don't. */
const openUserFile = (files: Platform["userFiles"], name: string, bytes: Uint8Array) =>
  attempt(() => files.open(name, bytes)).pipe(
    Effect.mapError((error) => new UserError(error.message, "Couldn't open an attachment.")),
  );

const filesForCall = Effect.map(RequestOrigin, (origin) => interactionsFor(origin).userFiles);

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
  pickAttachments: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const existingBytes = asNumber(p?.existingBytes) ?? 0;
      return yield* pickComposeAttachments(existingBytes, files);
    }),

  getAttachmentData: (p) =>
    Effect.gen(function* () {
      const file = yield* attachmentOf(p);
      return yield* getAttachmentData(...file);
    }),

  openAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const file = yield* attachmentOf(p);
      const filename = yield* requiredString(p?.filename, "filename");
      const bytes = yield* getAttachmentBytes(...file);
      yield* openUserFile(files, filename, bytes);
      return { ok: true };
    }),

  openComposeAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const name = yield* requiredString(p?.name, "name");
      const base64 = yield* requiredString(p?.base64, "base64");
      yield* openUserFile(files, name, yield* evaluate(() => fromBase64(base64)));
      return { ok: true };
    }),

  proxyImage: (p) =>
    requiredString(p?.url, "url").pipe(
      Effect.flatMap(proxyRemoteImage),
      Effect.catch(() => Effect.succeed({ dataUrl: null })),
    ),

  getAttachment: (p) =>
    Effect.gen(function* () {
      const files = yield* filesForCall;
      const file = yield* attachmentOf(p);
      const filename = yield* requiredString(p?.filename, "filename");
      return yield* saveAttachment(...file, filename, files);
    }),
} satisfies Partial<Operations<MailOperations>>;
