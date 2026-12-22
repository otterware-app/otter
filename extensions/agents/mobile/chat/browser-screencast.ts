import type { RefObject } from "react";

import {
  screencastFrame,
  screencastPage,
  type BrowserStreamHandlers,
} from "../../client/agent-browser.ts";
import type { BrowserPageHandle } from "./browser-page.tsx";

type Frame = NonNullable<ReturnType<typeof screencastFrame>>;

export const errorDetail = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export function openScreencast(
  url: string,
  canvas: RefObject<BrowserPageHandle | null>,
  handlers: BrowserStreamHandlers,
  followTab: () => () => void,
): () => void {
  const socket = new WebSocket(url.replace(/^http/i, "ws"));
  socket.binaryType = "arraybuffer";
  const unfollow = followTab();
  let closed = false;
  let size: Frame["size"] = null;
  let latestJpeg: Frame["jpeg"] | null = null;
  let drawing = false;
  let shown = false;

  const close = () => {
    closed = true;
    socket.close();
    unfollow();
  };

  const drawLatest = async () => {
    while (latestJpeg) {
      if (closed) return;
      const jpeg = latestJpeg;
      latestJpeg = null;
      const drawn = await canvas.current?.drawFrame(
        jpeg,
        size?.cssWidth ?? 0,
        size?.cssHeight ?? 0,
      );
      if (drawn && !closed && !shown) {
        shown = true;
        handlers.onLive();
      }
    }
  };

  const draw = async () => {
    drawing = true;
    try {
      await drawLatest();
    } catch (error) {
      if (closed || !canvas.current) return;
      close();
      handlers.onFailed(errorDetail(error, "Couldn't display the browser page."));
    } finally {
      drawing = false;
    }
  };

  const readPage = (message: string) => {
    try {
      const page = screencastPage(message);
      if (page) handlers.onPage(page);
    } catch {
      return;
    }
  };

  const readFrame = (data: ArrayBuffer) => {
    const frame = screencastFrame(data);
    if (!frame) return;
    size = frame.size ?? size;
    latestJpeg = frame.jpeg;
    if (!drawing) void draw();
  };

  socket.addEventListener("message", ({ data }) => {
    if (closed) return;
    if (typeof data === "string") readPage(data);
    else if (data instanceof ArrayBuffer) readFrame(data);
  });
  socket.addEventListener("close", ({ code }) => {
    if (closed) return;
    closed = true;
    unfollow();
    handlers.onClosed(code);
  });
  return close;
}
