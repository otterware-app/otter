import { HttpBody, HttpClient, type HttpClientResponse } from "effect/http";
import { httpClient, httpCause } from "@otter/runtime/http";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { ComposeAttachment } from "@otter/contracts/mail-model";
import { fromBase64, sha256Hex, toBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { evaluate } from "@otter/runtime/effects";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged, draftFailure } from "../provider.ts";
import { askGraph, askGraphBytes } from "@otter/runtime/connections/graph";
import type { DraftMessage } from "./answers.ts";
import { messagePath } from "./messages.ts";

const INLINE_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 10 * 320 * 1024;

export type Uploaded = { id?: string; file: ComposeAttachment };

// The last PUT can return an empty body with an OData attachment URL in Location.
function uploadId(response: HttpClientResponse.HttpClientResponse) {
  const location = response.headers.location;
  if (!location) return;
  try {
    const path = decodeURIComponent(new URL(location).pathname);
    return /\/attachments\('([^']+)'\)\/?$/i.exec(path)?.[1];
  } catch {
    return;
  }
}

const files = S.Struct({
  value: S.optional(
    S.mutable(
      S.Array(
        S.Struct({
          id: S.String,
          name: S.String,
          size: S.Finite,
          isInline: S.optional(S.NullOr(S.Boolean)),
        }),
      ),
    ),
  ),
  "@odata.nextLink": S.optional(S.String),
});
type FileInfo = NonNullable<(typeof files.Type)["value"]>[number];
const attached = S.Struct({ id: S.optional(S.String) });
const uploadSession = S.Struct({ uploadUrl: S.String });

export const draftFiles = Effect.fnUntraced(function* (accountId: string, id: string) {
  const owner = mailboxSession(accountId);
  const found: FileInfo[] = [];
  let next: string | undefined = `${messagePath(id)}/attachments?$select=id,name,size,isInline`;
  while (next) {
    yield* evaluate(owner.assertActive);
    const page: typeof files.Type = yield* askGraph(files, accountId, next);
    found.push(...(page.value ?? []));
    next = page["@odata.nextLink"];
  }
  return found.filter((file) => !file.isInline);
});

const uploadInParts = Effect.fnUntraced(function* (
  owner: MailboxSession,
  path: string,
  attachment: ComposeAttachment,
  bytes: Uint8Array,
) {
  const { uploadUrl } = yield* askGraph(
    uploadSession,
    owner.accountId,
    `${path}/createUploadSession`,
    {
      method: "POST",
      body: {
        AttachmentItem: {
          attachmentType: "file",
          name: attachment.name,
          size: bytes.length,
          contentType: attachment.mimeType,
        },
      },
    },
  );
  const client = HttpClient.withScope(yield* httpClient);
  let id: string | undefined;
  for (let start = 0; start < bytes.length; start += UPLOAD_CHUNK_BYTES) {
    yield* evaluate(owner.assertActive);
    const chunk = bytes.subarray(start, start + UPLOAD_CHUNK_BYTES);
    const response = yield* client
      .put(uploadUrl, {
        headers: { "Content-Range": `bytes ${start}-${start + chunk.length - 1}/${bytes.length}` },
        body: HttpBody.raw(chunk),
      })
      .pipe(Effect.scoped, Effect.mapError(httpCause));
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(
        new UserError(
          `Couldn't upload ${attachment.name} to Outlook (${response.status}).`,
          `Couldn't upload an attachment to Outlook (${response.status}).`,
        ),
      );
    if (start + chunk.length === bytes.length) id = uploadId(response);
  }
  return id;
});

export const attach = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  attachments: ComposeAttachment[],
) {
  const uploaded: Uploaded[] = [];
  const owner = mailboxSession(accountId);
  const path = `${messagePath(draftId)}/attachments`;
  for (const attachment of attachments) {
    yield* evaluate(owner.assertActive);
    const bytes = yield* evaluate(() => fromBase64(attachment.base64));
    if (bytes.length > INLINE_ATTACHMENT_BYTES) {
      const id = yield* uploadInParts(owner, path, attachment, bytes);
      uploaded.push({ id, file: attachment });
      continue;
    }
    const file = yield* askGraph(attached, accountId, path, {
      method: "POST",
      body: {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: attachment.name,
        contentType: attachment.mimeType,
        contentBytes: toBase64(bytes),
      },
    });
    uploaded.push({ id: file.id, file: attachment });
  }
  return uploaded;
});

function addresses(rows: DraftMessage["toRecipients"]) {
  return (rows ?? [])
    .map((r) => r.emailAddress?.address?.toLowerCase())
    .sort()
    .join(",");
}

const sameContent = (a: DraftMessage, b: DraftMessage) =>
  a.subject === b.subject &&
  a.body?.content === b.body?.content &&
  addresses(a.toRecipients) === addresses(b.toRecipients) &&
  addresses(a.ccRecipients) === addresses(b.ccRecipients) &&
  addresses(a.bccRecipients) === addresses(b.bccRecipients);

// Each file write advances changeKey. Compare Graph's own representations of the
// message before and after the uploads, including the IDs that Graph assigned.
export const verifyUpload = Effect.fnUntraced(function* (
  accountId: string,
  saved: DraftMessage,
  current: DraftMessage,
  uploaded: Uploaded[],
) {
  if (!sameContent(saved, current)) return yield* new DraftChanged();

  const owner = mailboxSession(accountId);
  const files = yield* draftFiles(accountId, saved.id);
  if (files.length !== uploaded.length) return yield* new DraftChanged();
  const remaining = new Map(files.map((file) => [file.id, file]));
  const unmatched: { name: string; size: number; digest: string }[] = [];
  for (const { id, file } of uploaded) {
    if (id && remaining.delete(id)) continue;
    const bytes = yield* evaluate(() => fromBase64(file.base64));
    const digest = yield* sha256Hex(bytes);
    unmatched.push({ name: file.name, size: bytes.length, digest });
  }

  // A browser can hide Location, and the upload URL and Graph can use different ID formats.
  // Only these files need a read-back. Equal names and lengths do not prove equal contents.
  for (const { id, name, size } of remaining.values()) {
    const matches = (file: Pick<FileInfo, "name" | "size">) =>
      file.name === name && file.size === size;
    if (!unmatched.some(matches)) return yield* new DraftChanged();
    yield* evaluate(owner.assertActive);
    const path = `${messagePath(saved.id)}/attachments/${encodeURIComponent(id)}/$value`;
    const bytes = yield* askGraphBytes(accountId, path).pipe(
      Effect.catchTag("ProviderNotFound", () => Effect.fail(new DraftChanged())),
    );
    const digest = yield* sha256Hex(bytes);
    const index = unmatched.findIndex((file) => matches(file) && digest === file.digest);
    if (index < 0) return yield* new DraftChanged();
    unmatched.splice(index, 1);
  }
  if (unmatched.length) return yield* new DraftChanged();
}, Effect.mapError(draftFailure));
