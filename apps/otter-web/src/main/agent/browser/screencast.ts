import {
  screencastFrame,
  screencastPage,
  type BrowserStreamHandlers,
  type BrowserStreamView,
} from "@otter/client/agents/agent-browser";

type Frame = NonNullable<ReturnType<typeof screencastFrame>>;

// At most one frame decodes while the newest frame waits. Keep input coordinates
// paired with the image on screen, even during a resize.
export function openScreencast(
  view: BrowserStreamView,
  handlers: BrowserStreamHandlers,
  draw: (bitmap: ImageBitmap, size: Frame["size"]) => void,
) {
  let closed = false;
  let decoding = false;
  let waiting: Frame | null = null;
  let shown = false;

  async function decode(frame: Frame) {
    if (decoding) {
      waiting = frame;
      return;
    }
    decoding = true;
    try {
      const bitmap = await createImageBitmap(new Blob([frame.jpeg], { type: "image/jpeg" }));
      if (closed) return bitmap.close();
      draw(bitmap, frame.size);
      if (!shown) {
        shown = true;
        handlers.onLive();
      }
    } catch {
      // A damaged frame does not invalidate the next JPEG.
    } finally {
      decoding = false;
      const next = waiting;
      waiting = null;
      if (next && !closed) void decode(next);
    }
  }

  const opened = new WebSocket(view.url);
  opened.binaryType = "arraybuffer";
  opened.addEventListener("message", ({ data }) => {
    if (closed) return;
    if (typeof data === "string") {
      try {
        const url = screencastPage(data);
        if (url) handlers.onPage(url);
      } catch {
        // The next valid message can still be shown.
      }
      return;
    }
    const frame = screencastFrame(data as ArrayBuffer);
    if (!frame) return;
    void decode(frame);
  });
  opened.addEventListener("close", ({ code }) => {
    if (closed) return;
    closed = true;
    waiting = null;
    handlers.onClosed(code);
  });
  return () => {
    closed = true;
    waiting = null;
    opened.close();
  };
}
