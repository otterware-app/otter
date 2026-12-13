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

export async function loadFolderTarget(
  env: Env,
  actor: AuthenticatedActor,
  id: string,
): Promise<Target> {
  const access = await folderAccess(env, actor.userId!, id, actor.keyScopeId);
  const folder = await env.DB.prepare("SELECT * FROM folder WHERE id = ?")
    .bind(id)
    .first<FolderRow>();
  if (!folder) throw new HttpError(404, "folder_not_found", "Folder not found.");
  return {
    type: "folder",
    id: folder.id,
    folderId: folder.id,
    name: folderName(folder),
    kind: folder.kind,
    isDrive: folder.parent_id === null,
    role: access.role,
  };
}

export async function loadArtifactTarget(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Target> {
  const artifact = await artifactRow(env, actor, reference);
  return {
    type: "artifact",
    id: artifact.id,
    folderId: artifact.folder_id,
    name: artifact.title,
    slug: artifact.slug,
    isDrive: false,
    role: artifact.role,
  };
}

/** A folder and the folders above it, nearest first with the drive last. */
export async function folderChain(env: Env, folderId: string): Promise<FolderRow[]> {
  const result = await env.DB.prepare(
    `WITH RECURSIVE chain(depth, id) AS (
       SELECT 0, ?
       UNION ALL SELECT c.depth + 1, f.parent_id
         FROM chain c JOIN folder f ON f.id = c.id
        WHERE f.parent_id IS NOT NULL
     ) SELECT f.* FROM chain c JOIN folder f ON f.id = c.id ORDER BY c.depth`,
  )
    .bind(folderId)
    .all<FolderRow>();
  if (!result.results.length) throw new HttpError(404, "folder_not_found", "Folder not found.");
  return result.results;
}

export function placeholders(values: unknown[]): string {
  return values.map(() => "?").join(", ");
}
