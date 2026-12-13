import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { attempt } from "@otter/core/extension-kit";
import { getOtterUser, platform } from "@otter/core/extension-kit";
import type { DriveArtifact, DrivePreview } from "../shared/operations.ts";
import * as local from "./local.ts";
import { cacheFor, current } from "./cache.ts";
import { documentKind, keeps, kept, preview } from "./preview.ts";

const PREFETCH = 10;

const PREFETCH_EACH = 5 * 1024 * 1024;

const PREFETCH_ALL = 20 * 1024 * 1024;

const TEXT_KINDS = new Set<DrivePreview["kind"]>(["markdown", "table", "text", "workbook"]);

const downloads = Semaphore.makeUnsafe(1);

/**
 * Where files are kept (the iPhone, as its folder's list comes in): the folder's newest
 * documents, as its list last had them, kept ahead so they open at once, offline too. Small
 * ones only (text, tables, images, PDFs), one at a time, a few megabytes in all; pages and
 * videos open from Drive. Done when what was asked before it is too.
 */
export const prefetchFolder = Effect.fn("Drive.prefetch")(function* (folderId: string) {
  const user = getOtterUser()?.id;
  if (!user || !platform().files.uri) return;
  const cache = cacheFor(user);
  yield* Semaphore.withPermit(
    downloads,
    Effect.gen(function* () {
      if (!current(cache)) return;
      const documents =
        cache.lastListed.get(folderId) ??
        (yield* attempt(() => local.savedList<DriveArtifact[]>(user, `artifacts\n${folderId}`)))
          ?.data ??
        [];
      let budget = PREFETCH_ALL;
      for (const a of documents.slice(0, PREFETCH)) {
        const v = a.current;
        if (!v || v.byteSize > PREFETCH_EACH || v.byteSize > budget) continue;
        const kind = documentKind("", v.entryPath);
        if (!TEXT_KINDS.has(kind) && !keeps(kind, v.entryPath, "", v.byteSize)) continue;
        if (!current(cache)) return;
        if (yield* attempt(() => kept({ user, folder: folderId, id: a.id, version: v.number })))
          continue;
        if (!current(cache)) return;
        budget -= v.byteSize;
        yield* Effect.ignore(attempt(() => preview(a.id, folderId, v.number)));
      }
    }),
  );
});

export function prefetch(folderId: string) {
  return Effect.runPromise(prefetchFolder(folderId));
}
