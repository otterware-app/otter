import { Effect, Semaphore } from "effect";
import { mailApi } from "@otter/client/mail/api";
import type { MessageDetail } from "@otter/client/mail/types";

export type MessageAttachment = MessageDetail["attachments"][number];

const imageRequests = Semaphore.makeUnsafe(3);

export function loadMessageImage(
  params: { accountId: string; messageId: string; attachmentId: string },
  signal: AbortSignal,
) {
  // A stale row can leave the queue. An IPC already in flight must settle before its slot is free.
  const read = Effect.uninterruptible(Effect.tryPromise(() => mailApi.getAttachmentData(params)));
  return Effect.runPromise(imageRequests.withPermit(read), { signal });
}

export function decodeLink(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    // Sender-provided Content-IDs and telephone links can contain a literal percent.
    return value;
  }
}

export type InlineImageSource = {
  accountId: string;
  messageId: string;
  /** Lower-cased Content-ID → attachment (see `matchInlineImages`). */
  byCid: Map<string, MessageAttachment>;
};

export function matchInlineImages(
  html: string | null,
  attachments: MessageAttachment[],
): Map<string, MessageAttachment> {
  const byCid = new Map<string, MessageAttachment>();
  if (!html || attachments.length === 0) return byCid;
  const images = attachments.filter((a) => a.mimeType.startsWith("image/"));
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const src = /\bsrc\s*=\s*["']?cid:([^"'\s>]+)/i.exec(tag)?.[1];
    if (!src) continue;
    const cid = decodeLink(src).toLowerCase();
    const match = images.find((a) => a.contentId?.toLowerCase() === cid);
    if (match) byCid.set(cid, match);
  }
  return byCid;
}

export function loadFrameImages(
  doc: Document,
  source: InlineImageSource | undefined,
  fit: () => void,
  signal: AbortSignal,
) {
  const update = (img: HTMLImageElement, url: string) => {
    if (signal.aborted) return;
    img.addEventListener("load", fit, { once: true, signal });
    img.src = url;
  };
  // WebKit can block a remote image in the frame via Cross-Origin-Resource-Policy.
  const proxyBrokenImage = (img: HTMLImageElement) => {
    if (signal.aborted || img.dataset.otterProxied) return;
    const src = img.getAttribute("src") ?? "";
    if (!/^https?:/i.test(src)) return;
    if (img.getAttribute("width") === "1" && img.getAttribute("height") === "1") return;
    img.dataset.otterProxied = "1";
    void mailApi
      .proxyImage(src)
      .then((res) => {
        if (res?.dataUrl) update(img, res.dataUrl);
      })
      .catch(() => {});
  };
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    if (/^cid:/i.test(src) && source) {
      const attachment = source.byCid.get(decodeLink(src.slice(4)).toLowerCase());
      if (!attachment) return;
      const { accountId, messageId } = source;
      void loadMessageImage({ accountId, messageId, attachmentId: attachment.id }, signal)
        .then((data) => update(img, "data:" + attachment.mimeType + ";base64," + data.base64))
        .catch(() => {});
      return;
    }
    if (img.complete) {
      if (!img.naturalWidth && src) proxyBrokenImage(img);
      return;
    }
    img.addEventListener("load", fit, { once: true, signal });
    img.addEventListener(
      "error",
      () => {
        proxyBrokenImage(img);
        fit();
      },
      { once: true, signal },
    );
  });
}
