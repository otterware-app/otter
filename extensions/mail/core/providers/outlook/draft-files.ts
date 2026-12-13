import type { ComposeAttachment } from "@otter/contracts/mail-model";
import { fromBase64, sha256Hex, toBase64 } from "@otter/shared/bytes";
import { UserError } from "@otter/runtime/logger";
import { mailboxSession } from "@otter/runtime/connections/session";
import { DraftChanged } from "../provider.ts";
import { graph, graphAll, graphBytes, isNotFound } from "@otter/runtime/connections/graph";
import { messagePath, type ApiMessage } from "./messages.ts";

const INLINE_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 10 * 320 * 1024;

type FileInfo = { id: string; name: string; size: number; isInline?: boolean };
export type Uploaded = { id?: string; file: ComposeAttachment };

// The last PUT can return an empty body with an OData attachment URL in Location.
function uploadId(response: Response) {
  const location = response.headers.get("Location");
  if (!location) return;
  try {
    const path = decodeURIComponent(new URL(location).pathname);
    return /\/attachments\('([^']+)'\)\/?$/i.exec(path)?.[1];
  } catch {
    return;
  }
}

export async function draftFiles(accountId: string, id: string) {
  const files = await graphAll<FileInfo>(
    accountId,
    `${messagePath(id)}/attachments?$select=id,name,size,isInline`,
  );
  return files.filter((file) => !file.isInline);
}

export async function attach(
  accountId: string,
  draftId: string,
  attachments: ComposeAttachment[],
): Promise<Uploaded[]> {
  const uploaded: Uploaded[] = [];
  const owner = mailboxSession(accountId);
  const path = `${messagePath(draftId)}/attachments`;
  for (const attachment of attachments) {
    owner.assertActive();
    const bytes = fromBase64(attachment.base64);
    if (bytes.length <= INLINE_ATTACHMENT_BYTES) {
      const file = await graph<{ id?: string }>(accountId, path, {
        method: "POST",
        body: {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: attachment.name,
          contentType: attachment.mimeType,
          contentBytes: toBase64(bytes),
        },
      });
      uploaded.push({ id: file.id, file: attachment });
      continue;
    }
    const session = await graph<{ uploadUrl: string }>(accountId, `${path}/createUploadSession`, {
      method: "POST",
      body: {
        AttachmentItem: {
          attachmentType: "file",
          name: attachment.name,
          size: bytes.length,
          contentType: attachment.mimeType,
        },
      },
    });
    let id: string | undefined;
    for (let start = 0; start < bytes.length; start += UPLOAD_CHUNK_BYTES) {
      owner.assertActive();
      const chunk = bytes.subarray(start, start + UPLOAD_CHUNK_BYTES);
      const response = await fetch(session.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Range": `bytes ${start}-${start + chunk.length - 1}/${bytes.length}`,
        },
        body: chunk.slice(),
      });
      if (!response.ok) {
        throw new UserError(
          `Couldn't upload ${attachment.name} to Outlook (${response.status}).`,
          `Couldn't upload an attachment to Outlook (${response.status}).`,
        );
      }
      if (start + chunk.length === bytes.length) id = uploadId(response);
    }
    uploaded.push({ id, file: attachment });
  }
  return uploaded;
}

function addresses(rows: ApiMessage["toRecipients"]) {
  return (rows ?? [])
    .map((r) => r.emailAddress?.address?.toLowerCase())
    .sort()
    .join(",");
}

// Each file write advances changeKey. Compare Graph's own representations of the
// message before and after the uploads, including the IDs that Graph assigned.
export async function verifyUpload(
  accountId: string,
  saved: ApiMessage,
  current: ApiMessage,
  uploaded: Uploaded[],
) {
  if (
    saved.subject !== current.subject ||
    saved.body?.content !== current.body?.content ||
    addresses(saved.toRecipients) !== addresses(current.toRecipients) ||
    addresses(saved.ccRecipients) !== addresses(current.ccRecipients) ||
    addresses(saved.bccRecipients) !== addresses(current.bccRecipients)
  )
    throw new DraftChanged();

  const owner = mailboxSession(accountId);
  const files = await draftFiles(accountId, saved.id);
  if (files.length !== uploaded.length) throw new DraftChanged();
  const remaining = new Map(files.map((file) => [file.id, file]));
  const unmatched = [];
  for (const { id, file } of uploaded) {
    if (id && remaining.delete(id)) continue;
    const bytes = fromBase64(file.base64);
    unmatched.push({ name: file.name, size: bytes.length, digest: await sha256Hex(bytes) });
  }

  // A browser can hide Location, and the upload URL and Graph can use different ID formats.
  // Only these files need a read-back. Equal names and lengths do not prove equal contents.
  for (const { id, name, size } of remaining.values()) {
    const matches = (file: Pick<FileInfo, "name" | "size">) =>
      file.name === name && file.size === size;
    if (!unmatched.some(matches)) throw new DraftChanged();
    owner.assertActive();
    const path = `${messagePath(saved.id)}/attachments/${encodeURIComponent(id)}/$value`;
    const bytes = await graphBytes(accountId, path).catch((error: unknown) => {
      if (isNotFound(error)) throw new DraftChanged();
      throw error;
    });
    const digest = await sha256Hex(bytes);
    const index = unmatched.findIndex((file) => matches(file) && digest === file.digest);
    if (index < 0) throw new DraftChanged();
    unmatched.splice(index, 1);
  }
  if (unmatched.length) throw new DraftChanged();
}
