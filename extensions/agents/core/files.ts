import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/runtime/effects";
import { toBase64 } from "@otter/shared/bytes";
import type { ChatFile } from "@otter/contracts/agent-provider";

export const MAX_CHAT_FILE_BYTES = 50 * 1024 * 1024;

export function chatFilePath(href: string): string {
  let path = href;
  if (/^file:/i.test(path)) {
    const url = new URL(path);
    if (url.host && url.host !== "localhost") throw new Error("That file is on another computer.");
    path = url.pathname;
  } else if (/^sandbox:/i.test(path)) path = path.slice("sandbox:".length);
  return decodeURIComponent(path).replace(/:\d+(?:-\d+)?$/, "");
}

export function chatFile(name: string, bytes: Uint8Array, mimeType?: string): ChatFile {
  if (bytes.length > MAX_CHAT_FILE_BYTES)
    throw new Error("That file is too large to preview (50 MB max).");
  return {
    name,
    mimeType: mimeType || "application/octet-stream",
    size: bytes.length,
    data: toBase64(bytes),
  };
}

/** Downloads a provider-issued URL without forwarding the provider's credentials. */
const download = Effect.fnUntraced(function* (url: string) {
  const response = yield* attempt((signal) => fetch(url, { signal }));
  if (!response.ok || !response.body)
    return yield* Effect.fail(new Error(`Couldn't load the file (HTTP ${response.status}).`));
  const body = response.body;
  const reader = yield* Effect.acquireRelease(
    evaluate(() => body.getReader()),
    (reader) => attempt(() => reader.cancel()).pipe(Effect.ignore),
  );
  if (Number(response.headers.get("content-length")) > MAX_CHAT_FILE_BYTES)
    return yield* Effect.fail(new Error("That file is too large to preview (50 MB max)."));
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = yield* attempt(() => reader.read());
    if (done) break;
    size += value.length;
    if (size > MAX_CHAT_FILE_BYTES) {
      return yield* Effect.fail(new Error("That file is too large to preview (50 MB max)."));
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return yield* evaluate(() =>
    chatFile(
      decodeURIComponent(new URL(url).pathname.split("/").pop() || "Image"),
      bytes,
      response.headers.get("content-type") ?? undefined,
    ),
  );
});
export const downloadChatFile = (url: string) =>
  Effect.runPromise(
    download(url).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: 30_000,
        orElse: () =>
          Effect.fail(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
      }),
    ),
  );
