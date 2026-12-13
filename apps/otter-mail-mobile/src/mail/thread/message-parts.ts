import type { MessageDetail } from "@otter/client/mail/types";

// A fixed table width counts toward the parent table's minimum size in WebKit.
export function tableWidthLimit(width: string | null): string | undefined {
  const pixels = width?.trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
  return pixels ? `${pixels[1]}px` : undefined;
}

export function isImageSource(url: string): boolean {
  return /^(https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon);base64,)/i.test(url);
}

export function messageParts(body: Pick<MessageDetail, "bodyHtml" | "attachments">) {
  const sources = new Set<string>();
  for (const match of (body.bodyHtml ?? "").matchAll(/\ssrc\s*=\s*["']?\s*cid:<?([^"'<>\s]+)>?/gi))
    sources.add(match[1].toLowerCase());

  const files: MessageDetail["attachments"] = [];
  const inline: { file: MessageDetail["attachments"][number]; cid: string }[] = [];
  for (const attachment of body.attachments) {
    const { mimeType, contentId } = attachment;
    const cid = contentId?.trim().replace(/^<|>$/g, "").toLowerCase();
    if (cid && sources.has(cid) && isImageSource(`data:${mimeType};base64,`))
      inline.push({ file: attachment, cid });
    else files.push(attachment);
  }
  return { files, inline };
}

export function visibleFiles(
  parts: ReturnType<typeof messageParts>,
  images?: Record<string, string>,
) {
  if (!images) return parts.files;
  const failed = parts.inline.flatMap(({ file, cid }) =>
    Object.hasOwn(images, cid) ? [] : [file],
  );
  return failed.length ? [...parts.files, ...failed] : parts.files;
}
