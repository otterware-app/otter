import * as Effect from "effect/Effect";
import { interactionsFor, toBase64 } from "@otter/core/extension-kit";
import { documentAccess } from "./access.ts";

import * as answers from "./answers.ts";
import { ask, download as fetchFile } from "./transport.ts";
import { API, assertCurrent } from "./account.ts";
import { ref } from "./documents.ts";
import { safeName } from "./names.ts";

const THUMBNAILS = "https://usercontent.otterware.app/raw/thumbnail/";

/**
 * A thumbnail as a data URL: Drive serves them same-site only, which the
 * desktop app's pages aren't, so its cards ask here when the image won't load.
 */
export const thumbnail = Effect.fnUntraced(function* (id: string, folderId?: string) {
  const { auth } = yield* documentAccess(id, folderId);
  const url = auth.cache.thumbnails.get(id);
  if (!url) return null;
  if (!url.startsWith(THUMBNAILS))
    return yield* Effect.fail(new Error("Not an Otter Drive thumbnail."));
  const file = yield* fetchFile(url, "image/*").pipe(
    Effect.catchTag(
      [
        "ProviderNotFound",
        "ProviderSignedOut",
        "ProviderRefused",
        "ProviderOffline",
        "ProviderTimedOut",
        "ProviderRateLimited",
      ],
      (refused) =>
        refused.code === "expired_grant" || refused.code === "thumbnail_not_found"
          ? Effect.succeed(null)
          : Effect.fail(refused),
    ),
  );
  yield* assertCurrent(auth);
  if (!file) {
    if (auth.cache.thumbnails.get(id) === url) auth.cache.thumbnails.delete(id);
    return null;
  }
  const { type, bytes } = file;
  if (!type.startsWith("image/") || bytes.length > 2_000_000) return null;
  return `data:${type};base64,${toBase64(bytes)}`;
});

export const download = Effect.fnUntraced(function* (
  id: string,
  folderId: string | undefined,
  versionNumber?: number,
  origin?: number,
) {
  const { userFiles } = yield* interactionsFor(origin);
  const { auth, folder, raw } = yield* documentAccess(id, folderId);
  let entry = raw.currentVersion;
  if (versionNumber && versionNumber !== entry?.number) {
    const all = yield* ask(answers.readVersions, `${API}/artifacts/${ref(id)}/versions`, {
      auth,
      folder,
    });
    entry = all.data.find((v) => v.number === versionNumber) ?? null;
  }
  if (!entry) return yield* Effect.fail(new Error("This document has no files yet."));
  const query = new URLSearchParams();
  if (versionNumber) query.set("version", String(versionNumber));
  if (entry.fileCount === 1) {
    query.set("path", entry.entryPath);
    const { bytes } = yield* fetchFile(`${API}/artifacts/${ref(id)}/content?${query}`, "*/*", {
      auth,
      folder,
    });
    const name = safeName(entry.entryPath.split("/").pop() ?? "") || raw.slug;
    return yield* userFiles.save(name, bytes);
  }
  const { bytes } = yield* fetchFile(
    `${API}/artifacts/${ref(id)}/download${query.size ? `?${query}` : ""}`,
    "application/zip",
    { auth, folder },
  );
  return yield* userFiles.save(`${raw.slug}.zip`, bytes);
});
