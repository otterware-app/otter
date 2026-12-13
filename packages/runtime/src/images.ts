import { toBase64 } from "@otter/shared/bytes";

const MAX_IMAGE_BYTES = 300 * 1024;
const FETCH_TIMEOUT_MS = 6_000;

export async function fetchImageAsDataUrl(url: string): Promise<string | null> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.startsWith("image/")) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
  return `data:${contentType.split(";")[0]};base64,${toBase64(bytes)}`;
}
