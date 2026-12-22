import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Effect from "effect/Effect";
import { decodeFirst, decodeRows } from "../database";
import { artifactRow } from "../artifacts/records";
import { folderAccess, type AccessRole, FolderRow } from "../folders";
import { HttpError } from "../http";
import type { AuthenticatedActor } from "../types";

export type Target = {
  id: string;
  folderId: string;
  name: string;
  role: AccessRole;
} & (
  | { type: "folder"; kind: FolderRow["kind"]; isDrive: boolean }
  | { type: "artifact"; slug: string; isDrive: false }
);

export function folderName(folder: FolderRow): string {
  return folder.kind === "personal" ? "My Drive" : folder.name;
}

export function resourceColumn(target: Target): "folder_id" | "artifact_id" {
  return target.type === "folder" ? "folder_id" : "artifact_id";
}

export const loadFolderTarget = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  id: string,
): Effect.fn.Return<Target, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const access = yield* folderAccess(actor.userId!, id, actor.keyScopeId);
  const folder = yield* sql`SELECT * FROM folder WHERE id = ${id}`.pipe(decodeFirst(FolderRow));
  if (!folder)
    return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));
  return {
    type: "folder",
    id: folder.id,
    folderId: folder.id,
    name: folderName(folder),
    kind: folder.kind,
    isDrive: folder.parent_id === null,
    role: access.role,
  };
});

export const loadArtifactTarget = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Target, Error | SqlError | HttpError, D1Client> {
  const artifact = yield* artifactRow(actor, reference);
  return {
    type: "artifact",
    id: artifact.id,
    folderId: artifact.folder_id,
    name: artifact.title,
    slug: artifact.slug,
    isDrive: false,
    role: artifact.role,
  };
});

/** A folder and the folders above it, nearest first with the drive last. */
export const folderChain = Effect.fnUntraced(function* (
  folderId: string,
): Effect.fn.Return<FolderRow[], Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const result = yield* sql`WITH RECURSIVE chain(depth, id) AS (
       SELECT 0, ${folderId}
       UNION ALL SELECT c.depth + 1, f.parent_id
         FROM chain c JOIN folder f ON f.id = c.id
        WHERE f.parent_id IS NOT NULL
     ) SELECT f.* FROM chain c JOIN folder f ON f.id = c.id ORDER BY c.depth`.pipe(
    decodeRows(FolderRow),
  );
  if (!result.length)
    return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));
  return result;
});
