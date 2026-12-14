import { platform, toBase64 } from "@otter/core/extension-kit";
import { type ApiSuccess, type ArtifactVersion } from "@otter/contracts/drive";
import { documentAccess } from "./access.ts";

import { call, DriveHttpError, request } from "./transport.ts";
import { API, assertCurrent } from "./account.ts";
import { ref } from "./documents.ts";
import { safeName } from "./names.ts";

const THUMBNAILS = "https://usercontent.otterware.app/raw/thumbnail/";

/**
 * A thumbnail as a data URL: Drive serves them same-site only, which the
 * desktop app's pages aren't, so its cards ask here when the image won't load.
 */
export async function thumbnail(id: string, folderId?: string): Promise<string | null> {
  const { auth } = await documentAccess(id, folderId);
  const url = auth.cache.thumbnails.get(id);
  if (!url) return null;
  if (!url.startsWith(THUMBNAILS)) throw new Error("Not an Otter Drive thumbnail.");
  const response = await call(url, { headers: { accept: "image/*" } }).catch((error: unknown) => {
    if (
      error instanceof DriveHttpError &&
      (error.code === "expired_grant" || error.code === "thumbnail_not_found")
    )
      return null;
    throw error;
  });
  if (!response) {
    assertCurrent(auth);
    if (auth.cache.thumbnails.get(id) === url) auth.cache.thumbnails.delete(id);
    return null;
  }
  const type = response.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  assertCurrent(auth);
  if (!type.startsWith("image/") || bytes.length > 2_000_000) return null;
  return `data:${type};base64,${toBase64(bytes)}`;
}

export async function download(
  id: string,
  folderId: string | undefined,
  versionNumber?: number,
  files = platform().userFiles,
): Promise<boolean> {
  const { auth, folder, raw } = await documentAccess(id, folderId);
  let entry = raw.currentVersion;
  if (versionNumber && versionNumber !== entry?.number) {
    const all = await request<ApiSuccess<ArtifactVersion[]>>(
      `${API}/artifacts/${ref(id)}/versions`,
      {},
      auth,
      folder,
    );
    entry = all.data.find((v) => v.number === versionNumber) ?? null;
  }
  if (!entry) throw new Error("This document has no files yet.");
  const query = new URLSearchParams();
  if (versionNumber) query.set("version", String(versionNumber));
  if (entry.fileCount === 1) {
    query.set("path", entry.entryPath);
    const response = await call(
      `${API}/artifacts/${ref(id)}/content?${query}`,
      { headers: { accept: "*/*" } },
      auth,
      folder,
    );
    const name = safeName(entry.entryPath.split("/").pop() ?? "") || raw.slug;
    return files.save(name, new Uint8Array(await response.arrayBuffer()));
  }
  const response = await call(
    `${API}/artifacts/${ref(id)}/download${query.size ? `?${query}` : ""}`,
    { headers: { accept: "application/zip" } },
    auth,
    folder,
  );
  return files.save(`${raw.slug}.zip`, new Uint8Array(await response.arrayBuffer()));
}
