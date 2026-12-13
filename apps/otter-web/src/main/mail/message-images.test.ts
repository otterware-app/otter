import { describe, expect, it, vi } from "vite-plus/test";
import { mailApi } from "@otter/client/mail/api";
import { loadMessageImage, matchInlineImages } from "./message-images";

vi.mock("@otter/client/mail/api", () => ({ mailApi: { getAttachmentData: vi.fn() } }));

describe("inline images", () => {
  it("matches escaped Content-IDs case-insensitively and tolerates a malformed percent escape", () => {
    const image = {
      id: "photo",
      contentId: "IMG@1",
      mimeType: "image/jpeg",
      filename: "photo",
      size: 5,
    };
    const malformed = { ...image, contentId: "literal%id" };
    const images = matchInlineImages(
      '<img src="cid:img%401"><img src="CID:literal%id"><img src="cid:unknown">',
      [image, malformed],
    );
    expect([...images]).toEqual([
      ["img@1", image],
      ["literal%id", malformed],
    ]);
  });

  it("drops queued work on navigation but holds in-flight slots until IPC settles", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const read = vi.mocked(mailApi.getAttachmentData).mockImplementation(async () => {
      await pending;
      return { base64: "", size: 0 };
    });
    const start = (attachmentId: string, signal: AbortSignal) =>
      loadMessageImage({ accountId: "work", messageId: "message", attachmentId }, signal);
    const first = new AbortController();
    const stale = new AbortController();
    const next = new AbortController();
    const requests = Promise.allSettled([
      start("1", first.signal),
      start("2", first.signal),
      start("3", first.signal),
      start("4", stale.signal),
      start("5", next.signal),
    ]);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    first.abort();
    stale.abort();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(read).toHaveBeenCalledTimes(3);
    finish();
    expect((await requests).map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
      "rejected",
      "rejected",
      "fulfilled",
    ]);
    expect(read.mock.calls.map(([params]) => params.attachmentId)).toEqual(["1", "2", "3", "5"]);
  });
});
