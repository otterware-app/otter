/**
 * Files attached to an agent chat turn (pasted, dropped, or picked).
 * Each is copied into the app's assistant-attachments folder, so the agent
 * reads a stable copy that outlives the original (a dragged Downloads file, a
 * pasted screenshot that only ever existed in memory).
 */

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
export async function stagedAttachmentUri(id: string, name: string): Promise<string | null> {
  const { files } = platform();
  if (!files.uri || !UUID.test(id)) return null;
  const file = fileName(id, name);
  const kept = (await files.list(ATTACHMENTS_DIR)).some((info) => info.name === file);
  return kept ? files.uri(`${ATTACHMENTS_DIR}/${file}`) : null;
}

export async function stageAttachment(
  name: string,
  mime: string,
  bytes: Uint8Array,
): Promise<ChatAttachment> {
  const type = mimeFor(name, mime);
  if (bytes.byteLength === 0) throw new UserError(`'${name}' is empty or could not be read.`);
  if (bytes.byteLength > limitFor(type)) {
    throw new UserError(
      `'${name}' exceeds the ${limitFor(type) / 1024 / 1024} MB attachment limit.`,
    );
  }
  const id = crypto.randomUUID();
  const file = `${ATTACHMENTS_DIR}/${fileName(id, name)}`;
  await platform().files.write(file, bytes);
  return {
    id,
    name,
    mime: type,
    size: bytes.byteLength,
    path: file,
    kind: type.startsWith("image/") ? "image" : "file",
  };
}

export async function readAttachment(attachment: ChatAttachment): Promise<Uint8Array> {
  let bytes: Uint8Array | null;
  try {
    bytes = await platform().files.read(attachment.path);
  } catch {
    throw new UserError(`Couldn't read '${attachment.name}'.`, "Couldn't read a chat attachment.");
  }
  if (!bytes) throw new UserError(`'${attachment.name}' is no longer attached.`);
  return bytes;
}

export async function dataUrl(attachment: ChatAttachment): Promise<string> {
  return `data:${attachment.mime};base64,${toBase64(await readAttachment(attachment))}`;
}
