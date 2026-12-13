import { fromBase64, toBase64 } from "@otter/shared/bytes";
import type { ByteStream, Platform } from "@otter/runtime/platform";

import { native } from "./native.ts";

const WRITE_CHUNK = 64 * 1024;

const abortError = (signal: AbortSignal) =>
  signal.reason ?? new DOMException("The request timed out.", "TimeoutError");

async function openCancelableSocket(
  host: string,
  port: number,
  tls: boolean,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (signal?.aborted) throw abortError(signal);
  if (
    typeof native.mailSocketCreate === "function" &&
    typeof native.mailSocketConnect === "function"
  ) {
    const socket = native.mailSocketCreate(host, port, tls);
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      native.mailSocketClose(socket);
    };
    if (signal?.aborted) {
      cancel();
      throw abortError(signal);
    }
    const connecting = native.mailSocketConnect(socket);
    if (!signal) {
      try {
        await connecting;
        return socket;
      } catch (error) {
        cancel();
        throw error;
      }
    }
    let settled = false;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        if (settled) return;
        settled = true;
        cancel();
        reject(abortError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    void connecting.catch(() => {});
    try {
      await Promise.race([connecting, aborted]);
      settled = true;
      if (signal.aborted) {
        cancel();
        throw abortError(signal);
      }
      return socket;
    } catch (error) {
      cancel();
      if (signal.aborted) throw abortError(signal);
      throw error;
    } finally {
      settled = true;
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  // Older native builds only expose `mailSocketOpen`: race with `signal` and close on settle.
  const opening = native.mailSocketOpen(host, port, tls);
  if (!signal) return opening;
  let settled = false;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => {
      if (settled) return;
      settled = true;
      void opening.then(
        (id) => native.mailSocketClose(id),
        () => {},
      );
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  void opening.catch(() => {});
  let socket: string;
  try {
    socket = await Promise.race([opening, aborted]);
    settled = true;
  } finally {
    settled = true;
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
  if (signal.aborted) {
    native.mailSocketClose(socket);
    throw abortError(signal);
  }
  return socket;
}

export const connectMailSocket: Platform["connect"] = async (host, port, { tls, signal }) => {
  const socket = await openCancelableSocket(host, port, tls, signal);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    native.mailSocketClose(socket);
  };
  const stream: ByteStream = {
    async read() {
      if (closed) return null;
      try {
        const value = await native.mailSocketRead(socket);
        if (closed) return null;
        if (value !== null) return fromBase64(value);
        close();
        return null;
      } catch (error) {
        if (closed) return null;
        close();
        throw error;
      }
    },
    async write(data) {
      try {
        for (let offset = 0; offset < data.length; offset += WRITE_CHUNK) {
          await native.mailSocketWrite(
            socket,
            toBase64(data.subarray(offset, offset + WRITE_CHUNK)),
          );
        }
      } catch (error) {
        close();
        throw error;
      }
    },
    async startTls() {
      try {
        await native.mailSocketStartTls(socket);
      } catch (error) {
        close();
        throw error;
      }
    },
    close,
  };
  return stream;
};
