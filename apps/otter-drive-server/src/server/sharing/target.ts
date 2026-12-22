import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { artifactRow } from "../artifacts/records";
import { folderAccess, type AccessRole, type FolderRow } from "../folders";
import { HttpError } from "../http";
import type { AuthenticatedActor, Env } from "../types";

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
  env: Env,
  actor: AuthenticatedActor,
  id: string,
): Effect.fn.Return<Target, Error | HttpError> {
  const access = yield* folderAccess(env, actor.userId!, id, actor.keyScopeId);
  const folder = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM folder WHERE id = ?").bind(id).first<FolderRow>(),
  );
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
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Target, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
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
  env: Env,
  folderId: string,
): Effect.fn.Return<FolderRow[], Error | HttpError> {
  const result = yield* attempt(() =>
    env.DB.prepare(
      `WITH RECURSIVE chain(depth, id) AS (
       SELECT 0, ?
       UNION ALL SELECT c.depth + 1, f.parent_id
         FROM chain c JOIN folder f ON f.id = c.id
        WHERE f.parent_id IS NOT NULL
     ) SELECT f.* FROM chain c JOIN folder f ON f.id = c.id ORDER BY c.depth`,
    )
      .bind(folderId)
      .all<FolderRow>(),
  );
  if (!result.results.length)
    return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));
  return result.results;
});

export function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(", ");
}
