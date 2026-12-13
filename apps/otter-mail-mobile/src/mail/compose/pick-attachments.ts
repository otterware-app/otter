import { mailApi } from "@otter/client/mail/api";
import {
  MAX_ATTACHMENT_TOTAL_BYTES,
  totalAttachmentBytes,
} from "@otter/client/mail/compose-attachments";
import type { ComposeAttachment } from "@otter/client/mail/types";
import { toBase64 } from "@otter/core";
import { fileBytes } from "@otter/mobile/file-bytes";
import { launchImageLibraryAsync } from "expo-image-picker";

export type AttachmentSource = "files" | "photos";

const oversized = "Attachments can't exceed 25 MB in total.";

export async function pickAttachments(
  source: AttachmentSource,
  files: ComposeAttachment[],
  add: (attachments: ComposeAttachment[]) => void,
) {
  let size = totalAttachmentBytes(files);
  if (source === "files") {
    const result = await mailApi.pickAttachments(size);
    add(result.attachments.map((file) => ({ ...file, key: file.key ?? crypto.randomUUID() })));
    if (result.error) throw new Error(result.error);
    return;
  }
  const result = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: 10,
  });
  if (result.canceled) return;
  for (const asset of result.assets) {
    if (asset.fileSize && size + asset.fileSize > MAX_ATTACHMENT_TOTAL_BYTES)
      throw new Error(oversized);
    const bytes = await fileBytes(asset.uri);
    size += bytes.byteLength;
    if (size > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error(oversized);
    const key = crypto.randomUUID();
    const extension = /\.([\da-z]+)$/i.exec(asset.uri)?.[1] ?? "jpg";
    add([
      {
        key,
        name: asset.fileName || `Photo-${key.slice(0, 8)}.${extension}`,
        mimeType: asset.mimeType ?? "image/jpeg",
        size: bytes.byteLength,
        base64: toBase64(bytes),
      },
    ]);
  }
}
