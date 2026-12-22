import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { sharedWithMeResponseSchema, type SharedItem } from "@otter/contracts/drive";
import { decodeRows, decodeFirst } from "../database";
import { artifactAccess, strongerRole } from "../access";
import {
  CURRENT_VERSION_COLUMNS,
  joinedCurrentVersion,
  mapArtifactRecord,
  thumbnailUrl,
  ArtifactListRow,
} from "../artifacts/records";
import { folderAccessOrNull, mapFolder, FolderRow } from "../folders";
import { json } from "../http";
import type { AuthenticatedActor, Env } from "../types";
import { folderChain } from "./target";

const IdRow = S.Struct({ id: S.String });
const SharedFlagRow = S.Struct({ shared: S.Number });

const readSharedWithMeResponse = S.decodeUnknownSync(sharedWithMeResponseSchema, { errors: "all" });

const SharedRow = S.Struct({
  shared_at: S.String,
  folder_slug: S.String,
  sb_id: S.NullOr(S.String),
  sb_email: S.NullOr(S.String),
  sb_name: S.NullOr(S.String),
  sb_image: S.NullOr(S.String),
  ow_email: S.String,
  ow_name: S.NullOr(S.String),
  ow_image: S.NullOr(S.String),
});
type SharedRow = typeof SharedRow.Type;
const SharedFolderRow = S.Struct({ ...FolderRow.fields, ...SharedRow.fields });
const SharedDocumentRow = S.Struct({
  ...ArtifactListRow.fields,
  ...SharedRow.fields,
  ow_id: S.String,
});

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

const loadShares = Effect.fnUntraced(function* (userId: string) {
  const sql = yield* D1Client;

  const [memberDrives, folderShares, artifactShares] = yield* Effect.all(
    [
      sql`SELECT id FROM folder WHERE parent_id IS NULL AND owner_user_id = ${userId}
       UNION SELECT drive_id FROM drive_member WHERE user_id = ${userId}`.pipe(decodeRows(IdRow)),
      sql`SELECT f.*, s.created_at AS shared_at, f.slug AS folder_slug,
              sb.id AS sb_id, sb.email AS sb_email, sb.name AS sb_name,
              sb.image AS sb_image,
              ow.email AS ow_email, ow.name AS ow_name, ow.image AS ow_image
         FROM share s JOIN folder f ON f.id = s.folder_id
         JOIN user ow ON ow.id = f.owner_user_id
         LEFT JOIN user sb ON sb.id = s.created_by_user_id
        WHERE s.user_id = ${userId}`.pipe(decodeRows(SharedFolderRow)),
      sql`SELECT a.*, ${sql.literal(CURRENT_VERSION_COLUMNS)},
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
        WHERE s.user_id = ${userId} AND a.state = 'published'`.pipe(decodeRows(SharedDocumentRow)),
    ],
    { concurrency: "unbounded" },
  );
  return {
    memberDriveIds: new Set(memberDrives.map((row) => row.id)),
    folders: folderShares,
    artifacts: artifactShares,
  };
});

export const sharedWithMe = Effect.fnUntraced(function* (env: Env, actor: AuthenticatedActor) {
  const sql = yield* D1Client;

  if (actor.keyScopeId) return json({ data: [] });
  const userId = actor.userId!;
  const { memberDriveIds, folders, artifacts } = yield* loadShares(userId);
  const items: SharedItem[] = [];
  for (const row of folders) {
    const access = yield* folderAccessOrNull(userId, row.id);
    if (!access || memberDriveIds.has(access.driveId)) continue;
    const shared = yield* sql`SELECT EXISTS(SELECT 1 FROM share WHERE folder_id = ${row.id})
           OR EXISTS(SELECT 1 FROM share_link WHERE folder_id = ${row.id}) AS shared`.pipe(
      decodeFirst(SharedFlagRow),
    );
    items.push({
      type: "folder",
      role: access.role,
      ...shareDetails(row, row.owner_user_id),
      folder: mapFolder(row, access.role, Boolean(shared?.shared)),
    });
  }
  for (const row of artifacts) {
    const viaFolder = yield* folderAccessOrNull(userId, row.folder_id);
    // A direct document share can be outside every folder this user can open.
    const driveId = viaFolder?.driveId ?? (yield* folderChain(row.folder_id)).at(-1)!.id;
    if (memberDriveIds.has(driveId)) continue;
    const role =
      strongerRole(viaFolder?.role ?? null, yield* artifactAccess({ userId }, row, null)) ??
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
