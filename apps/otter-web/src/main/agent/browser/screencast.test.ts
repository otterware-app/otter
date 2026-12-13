import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { openScreencast } from "./screencast";

function frame(cssWidth: number) {
  const meta = new TextEncoder().encode(JSON.stringify({ cssWidth, cssHeight: 600 }));
  const buffer = new ArrayBuffer(4 + meta.length + 1);
  new DataView(buffer).setUint32(0, meta.length);
  new Uint8Array(buffer, 4).set(meta);
  return new MessageEvent("message", { data: buffer });
}

afterEach(() => vi.unstubAllGlobals());

describe("the agent browser screencast", () => {
  it("draws the latest pending frame with its own dimensions and discards late decodes", async () => {
    class Socket extends EventTarget {
      static current: Socket;
      constructor() {
        super();
        Socket.current = this;
      }
      close = vi.fn();
    }
    vi.stubGlobal("WebSocket", Socket);
    const bitmap = { close: vi.fn() };
    let resolve!: () => void;
    const decode = vi.fn(
      () =>
        new Promise((done) => {
          resolve = () => done(bitmap);
        }),
    );
    vi.stubGlobal("createImageBitmap", decode);
    const handlers = { onPage: vi.fn(), onLive: vi.fn(), onClosed: vi.fn(), onFailed: vi.fn() };
    const draw = vi.fn();
    const close = openScreencast(
      { targetId: "tab", url: "wss://gateway.example/stream" },
      handlers,
      draw,
    );
    const socket = Socket.current;
    socket.dispatchEvent(frame(640));
    socket.dispatchEvent(frame(800));
    socket.dispatchEvent(frame(900));
    expect(decode).toHaveBeenCalledTimes(1);
    resolve();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledWith(bitmap, { cssWidth: 640, cssHeight: 600 });
    expect(decode).toHaveBeenCalledTimes(2);
    resolve();
    await Promise.resolve();
    expect(draw).toHaveBeenLastCalledWith(bitmap, { cssWidth: 900, cssHeight: 600 });
    expect(handlers.onLive).toHaveBeenCalledTimes(1);
    socket.dispatchEvent(frame(1200));
    socket.dispatchEvent(frame(1300));
    close();
    resolve();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(3);
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(handlers.onClosed).not.toHaveBeenCalled();
  });
});
