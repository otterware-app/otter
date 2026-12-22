import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { sharedWithMeResponseSchema, type SharedItem } from "@otter/contracts/drive";
import { artifactAccess, strongerRole } from "../access";
import {
  CURRENT_VERSION_COLUMNS,
  joinedCurrentVersion,
  mapArtifactRecord,
  thumbnailUrl,
  type ArtifactListRow,
} from "../artifacts/records";
import { folderAccessOrNull, mapFolder, type FolderRow } from "../folders";
import { json } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import { folderChain } from "./target";

const readSharedWithMeResponse = S.decodeUnknownSync(sharedWithMeResponseSchema, { errors: "all" });

interface SharedRow {
  shared_at: string;
  folder_slug: string;
  sb_id: string | null;
  sb_email: string | null;
  sb_name: string | null;
  sb_image: string | null;
  ow_email: string;
  ow_name: string | null;
  ow_image: string | null;
}

function shareDetails(row: SharedRow, ownerId: string) {
  return {
    sharedAt: row.shared_at,
    sharedBy:
      row.sb_id && row.sb_email
        ? {
            userId: row.sb_id,
            email: row.sb_email,
            name: row.sb_name,
            image: row.sb_image,
          }
        : null,
    owner: {
      userId: ownerId,
      email: row.ow_email,
      name: row.ow_name,
      image: row.ow_image,
    },
    folderSlug: row.folder_slug,
  };
}

const loadShares = Effect.fnUntraced(function* (env: Env, userId: string) {
  const [memberDrives, folderShares, artifactShares] = yield* Effect.all(
    [
      attempt(() =>
        env.DB.prepare(
          `SELECT id FROM folder WHERE parent_id IS NULL AND owner_user_id = ?
       UNION SELECT drive_id FROM drive_member WHERE user_id = ?`,
        )
          .bind(userId, userId)
          .all<{ id: string }>(),
      ),
      attempt(() =>
        env.DB.prepare(
          `SELECT f.*, s.created_at AS shared_at, f.slug AS folder_slug,
              sb.id AS sb_id, sb.email AS sb_email, sb.name AS sb_name,
              sb.image AS sb_image,
              ow.email AS ow_email, ow.name AS ow_name, ow.image AS ow_image
         FROM share s JOIN folder f ON f.id = s.folder_id
         JOIN user ow ON ow.id = f.owner_user_id
         LEFT JOIN user sb ON sb.id = s.created_by_user_id
        WHERE s.user_id = ?`,
        )
          .bind(userId)
          .all<FolderRow & SharedRow>(),
      ),
      attempt(() =>
        env.DB.prepare(
          `SELECT a.*, ${CURRENT_VERSION_COLUMNS},
              s.created_at AS shared_at, f.slug AS folder_slug,
              sb.id AS sb_id, sb.email AS sb_email, sb.name AS sb_name,
              sb.image AS sb_image,
              ow.id AS ow_id, ow.email AS ow_email, ow.name AS ow_name,
              ow.image AS ow_image
         FROM share s JOIN artifact a ON a.id = s.artifact_id
         JOIN folder f ON f.id = a.folder_id
         JOIN user ow ON ow.id = a.owner_user_id
         LEFT JOIN artifact_version v ON v.id = a.current_version_id
         LEFT JOIN user sb ON sb.id = s.created_by_user_id
        WHERE s.user_id = ? AND a.state = 'published'`,
        )
          .bind(userId)
          .all<ArtifactListRow & SharedRow & { ow_id: string }>(),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return {
    memberDriveIds: new Set(memberDrives.results.map((row) => row.id)),
    folders: folderShares.results,
    artifacts: artifactShares.results,
  };
});

export const sharedWithMe = Effect.fnUntraced(function* (env: Env, actor: AuthenticatedActor) {
  if (actor.keyScopeId) return json({ data: [] });
  const userId = actor.userId!;
  const { memberDriveIds, folders, artifacts } = yield* loadShares(env, userId);
  const items: SharedItem[] = [];
  for (const row of folders) {
    const access = yield* folderAccessOrNull(env, userId, row.id);
    if (!access || memberDriveIds.has(access.driveId)) continue;
    const shared = yield* attempt(() =>
      env.DB.prepare(
        `SELECT EXISTS(SELECT 1 FROM share WHERE folder_id = ?)
           OR EXISTS(SELECT 1 FROM share_link WHERE folder_id = ?) AS shared`,
      )
        .bind(row.id, row.id)
        .first<{ shared: number }>(),
    );
    items.push({
      type: "folder",
      role: access.role,
      ...shareDetails(row, row.owner_user_id),
      folder: mapFolder(row, access.role, Boolean(shared?.shared)),
    });
  }
  for (const row of artifacts) {
    const viaFolder = yield* folderAccessOrNull(env, userId, row.folder_id);
    // A direct document share can be outside every folder this user can open.
    const driveId = viaFolder?.driveId ?? (yield* folderChain(env, row.folder_id)).at(-1)!.id;
    if (memberDriveIds.has(driveId)) continue;
    const role =
      strongerRole(viaFolder?.role ?? null, yield* artifactAccess(env, { userId }, row, null)) ??
      "viewer";
    items.push({
      type: "artifact",
      role,
      ...shareDetails(row, row.ow_id),
      artifact: mapArtifactRecord(env, row, joinedCurrentVersion(row), row.folder_slug, {
        thumbnailUrl: yield* thumbnailUrl(env, row),
        role,
        shared: true,
      }),
    });
  }
  items.sort((left, right) => right.sharedAt.localeCompare(left.sharedAt));
  return json(yield* evaluate(() => readSharedWithMeResponse({ data: items })));
});
