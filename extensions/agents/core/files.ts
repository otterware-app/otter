import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Bytes from "effect/Bytes";
import { HttpClient, type HttpClientError } from "effect/http";
import { evaluate } from "@otter/runtime/effects";
import { httpCause, httpClient } from "@otter/runtime/http";
import {
  connectionFailure,
  providerFailure,
  providerRefusal,
  retryAt,
} from "@otter/runtime/connections/provider-failure";
import { OperationFailed, ProviderTimedOut } from "@otter/contracts/failures";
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

const tooLarge = () =>
  new OperationFailed({ message: "That file is too large to preview (50 MB max)." });

export function chatFile(name: string, bytes: Uint8Array, mimeType?: string): ChatFile {
  if (bytes.length > MAX_CHAT_FILE_BYTES) throw tooLarge();
  return {
    name,
    mimeType: mimeType || "application/octet-stream",
    size: bytes.length,
    data: toBase64(bytes),
  };
}

const downloadFailed = (error: HttpClientError.HttpClientError) =>
  connectionFailure(httpCause(error), "Couldn't load the file.");

export const downloadChatFile = Effect.fnUntraced(
  function* (url: string) {
    const client = HttpClient.withScope(yield* httpClient);
    const response = yield* client.get(url).pipe(Effect.mapError(downloadFailed));
    const { status, headers } = response;
    if (status < 200 || status >= 300)
      return yield* providerRefusal(
        status,
        `Couldn't load the file (HTTP ${status}).`,
        retryAt(headers["retry-after"] ?? null, yield* Clock.currentTimeMillis),
      );
    if (Number(headers["content-length"]) > MAX_CHAT_FILE_BYTES) return yield* tooLarge();
    let size = 0;
    const chunks = yield* response.stream.pipe(
      Stream.mapError(downloadFailed),
      Stream.tap((chunk) => {
        size += chunk.length;
        return size > MAX_CHAT_FILE_BYTES ? Effect.fail(tooLarge()) : Effect.void;
      }),
      Stream.runCollect,
    );
    return yield* evaluate(() =>
      chatFile(
        decodeURIComponent(new URL(url).pathname.split("/").pop() || "Image"),
        Bytes.concat(chunks),
        headers["content-type"],
      ),
    ).pipe(Effect.mapError(providerFailure));
  },
  Effect.scoped,
  Effect.timeoutOrElse({
    duration: 30_000,
    orElse: () =>
      Effect.fail(new ProviderTimedOut({ message: "The operation was aborted due to timeout" })),
  }),
);
