import * as Data from "effect/Data";
import * as S from "effect/Schema";
import { apiErrorSchema } from "@otter/contracts/drive";

const readError = S.decodeUnknownResult(apiErrorSchema);

export class SlugTaken extends Data.TaggedError("SlugTaken")<{ message: string }> {}
export interface ApiRequestInit extends RequestInit {
  folderId?: string | undefined;
}

export async function api(path: string, init: ApiRequestInit = {}): Promise<unknown> {
  const { folderId, ...requestInit } = init;
  const headers = new Headers(requestInit.headers);
  headers.set("accept", "application/json");
  if (folderId) {
    headers.set("x-otterdrive-folder", folderId);
  }
  if (requestInit.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, { ...requestInit, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const parsed = readError(body);
    if (parsed._tag === "Success" && parsed.success.error.code === "slug_exists")
      throw new SlugTaken({ message: parsed.success.error.message });
    throw new Error(
      parsed._tag === "Success"
        ? parsed.success.error.message
        : `Request failed (${response.status})`,
    );
  }
  if (response.status === 204) return undefined;
  return response.json();
}
