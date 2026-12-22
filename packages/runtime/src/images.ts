import { attempt } from "./effects.ts";
import * as Effect from "effect/Effect";
import { toBase64 } from "@otter/shared/bytes";

const MAX_IMAGE_BYTES = 300 * 1024;
const FETCH_TIMEOUT_MS = 6_000;

export const fetchImageAsDataUrlEffect = Effect.fnUntraced(
  function* (url: string) {
    const signal = yield* Effect.abortSignal;
    const response = yield* attempt(() => fetch(url, { signal }));
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) return null;
    const bytes = new Uint8Array(yield* attempt(() => response.arrayBuffer()));
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
    return `data:${contentType.split(";")[0]};base64,${toBase64(bytes)}`;
  },
  Effect.scoped,
  Effect.timeout(FETCH_TIMEOUT_MS),
);
export const fetchImageAsDataUrl = (...args: Parameters<typeof fetchImageAsDataUrlEffect>) =>
  Effect.runPromise(fetchImageAsDataUrlEffect(...args));
