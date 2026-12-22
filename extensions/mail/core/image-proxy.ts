import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { toBase64 } from "@otter/shared/bytes";

const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 12_000;

// What a browser would show for an image its server didn't label (or labeled
// application/octet-stream).
function sniffImage(bytes: Uint8Array): string | null {
  const starts = (at: number, ...signature: number[]) =>
    signature.every((byte, i) => bytes[at + i] === byte);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/**
 * Fetch a remote email image in the backend and return it as a data URL. The
 * renderer's iframe can't load some remote images directly — e.g. anything
 * served with `Cross-Origin-Resource-Policy: same-origin` (Anthropic/Cloudflare
 * do this) is blocked by WebKit because the frame's origin isn't the image's.
 * The desktop backend has no such policy, so it can act as the image proxy
 * every mail client uses. (In a browser the fetch is subject to CORS, so this
 * only rescues images whose servers allow it.) Rejects non-image / oversized
 * responses.
 */
export const proxyRemoteImage = Effect.fn("Mail.proxyImage")(function* (url: string) {
  const { protocol } = yield* Effect.try({
    try: () => new URL(url),
    catch: () => new Error("invalid url"),
  });
  if (protocol !== "http:" && protocol !== "https:")
    return yield* Effect.fail(new Error(`unsupported protocol: ${protocol}`));
  return yield* attempt((signal) => fetchImage(url, signal)).pipe(Effect.timeout(TIMEOUT_MS));
});

async function fetchImage(url: string, signal: AbortSignal) {
  const res = await fetch(url, {
    signal,
    redirect: "follow",
    headers: {
      // A browser-like UA + Accept so CDNs don't reject a bare fetch.
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_PROXY_IMAGE_BYTES) throw new Error("image too large");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_PROXY_IMAGE_BYTES) throw new Error("image too large");
  const contentType = res.headers.get("content-type") ?? "";
  const mime = contentType.startsWith("image/")
    ? contentType.split(";")[0].trim()
    : sniffImage(bytes);
  if (!mime) throw new Error(`not an image: ${contentType || "unknown"}`);
  return { dataUrl: `data:${mime};base64,${toBase64(bytes)}` };
}
