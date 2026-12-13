import * as Effect from "effect/Effect";
import { request } from "@otter/client/bridge";
import type { ComposeAttachment, MessageDetail } from "./types.ts";

export { MAX_ATTACHMENT_TOTAL_BYTES } from "@otter/contracts/mail-model";

type Attachment = Pick<MessageDetail["attachments"][number], "id" | "filename" | "mimeType">;

// A draft replaces all its attachments on save. Release the complete ordered
// list to the composer only after every part has loaded.
export function loadMessageAttachments(
  accountId: string,
  messageId: string,
  attachments: readonly Attachment[],
  signal?: AbortSignal,
): Promise<ComposeAttachment[]> {
  return Effect.runPromise(
    Effect.forEach(
      attachments,
      ({ id, filename, mimeType }) =>
        request("gmail:getAttachmentData", { accountId, messageId, attachmentId: id }).pipe(
          Effect.map(({ base64, size }) => ({ key: id, name: filename, mimeType, base64, size })),
        ),
      { concurrency: 3 },
    ),
    { signal },
  );
}

export function totalAttachmentBytes(files: readonly ComposeAttachment[] | null) {
  return (files ?? []).reduce((total, { size, base64 }) => {
    if (size > 0) return total + size;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return total + Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
  }, 0);
}

export const autosaveDelayMs = (files: readonly ComposeAttachment[] | null) =>
  totalAttachmentBytes(files) > 1024 * 1024 ? 5_000 : 1_500;

export function attachmentSignature(files: readonly ComposeAttachment[] | null) {
  return JSON.stringify(
    (files ?? []).map(({ key, name, mimeType, size }) => [key, name, mimeType, size]),
  );
}
