import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import { toBase64 } from "@otter/shared/bytes";
import { httpClient } from "./http.ts";

const MAX_IMAGE_BYTES = 300 * 1024;
const FETCH_TIMEOUT_MS = 6_000;

export const fetchImageAsDataUrl = Effect.fnUntraced(
  function* (url: string) {
    const client = HttpClient.withScope(yield* httpClient);
    const response = yield* client.get(url);
    if (response.status < 200 || response.status >= 300) return null;
    const contentType = response.headers["content-type"] ?? "";
    if (!contentType.startsWith("image/")) return null;
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
    return `data:${contentType.split(";")[0]};base64,${toBase64(bytes)}`;
  },
  Effect.scoped,
  Effect.timeout(FETCH_TIMEOUT_MS),
);
