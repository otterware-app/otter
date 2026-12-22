import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { type Artifact, type ArtifactFile, type ArtifactVersion } from "@otter/contracts/drive";
import { decodeFirst } from "../database";
import { assertCanWrite, canReadWithKey } from "../actor";
import { signContentGrant, signThumbnailGrant } from "../content";
import { artifactAccess } from "../access";
import { HttpError } from "../http";
import { type AccessRole } from "../folders";
import { type AuthenticatedActor, type Env } from "../types";

const SharedRow = S.Struct({ shared: S.Number });
const SlugRow = S.Struct({ slug: S.String });

export const ArtifactRow = S.Struct({
  id: S.String,
  folder_id: S.String,
  owner_user_id: S.NullOr(S.String),
  created_by_actor_type: S.Literals(["user", "api_key"]),
  created_by_actor_id: S.String,
  slug: S.String,
  title: S.String,
  description: S.String,
  state: S.Literals(["draft", "published"]),
  current_version_id: S.NullOr(S.String),
  version_count: S.Number,
  created_at: S.String,
  updated_at: S.String,
  archived_at: S.NullOr(S.String),
});
export type ArtifactRow = typeof ArtifactRow.Type;

export const VersionRow = S.Struct({
  id: S.String,
  artifact_id: S.String,
  number: S.Number,
  label: S.String,
  entry_path: S.String,
  created_at: S.String,
  created_by_user_id: S.NullOr(S.String),
  created_by_api_key_id: S.NullOr(S.String),
  created_by_name: S.NullOr(S.String),
  file_count: S.Number,
  byte_size: S.Number,
  content_hash: S.String,
  preview_r2_key: S.NullOr(S.String),
});
export type VersionRow = typeof VersionRow.Type;

/** A document row with your access to it. */
export interface AccessibleArtifactRow extends ArtifactRow {
  role: AccessRole;
}

export const ArtifactListRow = S.Struct({
  ...ArtifactRow.fields,
  cv_id: S.NullOr(S.String),
  cv_number: S.NullOr(S.Number),
  cv_label: S.NullOr(S.String),
  cv_entry_path: S.NullOr(S.String),
  cv_created_at: S.NullOr(S.String),
  cv_created_by_user_id: S.NullOr(S.String),
  cv_created_by_api_key_id: S.NullOr(S.String),
  cv_created_by_name: S.NullOr(S.String),
  cv_file_count: S.NullOr(S.Number),
  cv_byte_size: S.NullOr(S.Number),
  cv_content_hash: S.NullOr(S.String),
  cv_preview_r2_key: S.NullOr(S.String),
});
export type ArtifactListRow = typeof ArtifactListRow.Type;

export const FileRow = S.Struct({
  version_id: S.String,
  path: S.String,
  content_type: S.String,
  size: S.Number,
  sha256: S.String,
  r2_key: S.String,
  storage_backend_id: S.NullOr(S.String),
});
export type FileRow = typeof FileRow.Type;

/** Drafts belong to whoever started them until they are published. */
function canModify(row: ArtifactRow, actor: AuthenticatedActor): boolean {
  if (row.state === "draft") {
    return row.created_by_actor_type === actor.type && row.created_by_actor_id === actor.id;
  }
  return true;
}

/**
 * The actor as seen by one document: your role on it (its folder's or its
 * own sharing's) instead of the folder you sent. Write checks use this, so
 * a document shared with you as a viewer stays read-only even when the
 * request names a folder you own.
 */
export function onDocument(
  actor: AuthenticatedActor,
  row: AccessibleArtifactRow,
): AuthenticatedActor {
  return { ...actor, roles: [row.role] };
}

export function mapVersion(row: VersionRow): ArtifactVersion {
  const actorId = row.created_by_user_id ?? row.created_by_api_key_id;
  return {
    id: row.id,
    number: row.number,
    label: row.label,
    entryPath: row.entry_path,
    createdAt: row.created_at,
    createdBy:
      actorId && row.created_by_name
        ? {
            id: actorId,
            name: row.created_by_name,
            type: row.created_by_user_id ? "user" : "api_key",
          }
        : null,
    fileCount: row.file_count,
    byteSize: row.byte_size,
    contentHash: row.content_hash,
  };
}

export function mapFile(row: FileRow): ArtifactFile {
  return {
    path: row.path,
    contentType: row.content_type,
    size: row.size,
    sha256: row.sha256,
  };
}

const versionById = Effect.fnUntraced(function* (
  id: string | null,
): Effect.fn.Return<ArtifactVersion | null, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  if (!id) return null;
  const row = yield* sql`SELECT * FROM artifact_version WHERE id = ${id}`.pipe(
    decodeFirst(VersionRow),
  );
  return row ? mapVersion(row) : null;
});

export function mapArtifactRecord(
  env: Env,
  row: ArtifactRow,
  currentVersion: ArtifactVersion | null,
  folderSlug: string,
  extras: {
    thumbnailUrl?: string | null;
    role?: AccessRole;
    shared?: boolean;
    preview?: PreviewLink & { contentType: string };
  } = {},
): Artifact {
  return {
    id: row.id,
    folderId: row.folder_id,
    organizationId: row.folder_id,
    ownerUserId: row.owner_user_id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    currentVersion,
    versionCount: row.version_count,
    url: new URL(`/${folderSlug}/a/${row.slug}/`, env.APP_URL).toString(),
    ...(extras.thumbnailUrl !== undefined ? { thumbnailUrl: extras.thumbnailUrl } : {}),
    ...(extras.role ? { role: extras.role } : {}),
    ...(extras.shared !== undefined ? { shared: extras.shared } : {}),
    ...(extras.preview ? { preview: extras.preview } : {}),
  };
}

type PreviewLink = { url: string; expiresAt: string };

/** A link that opens a version on the content host, as you: good for five minutes. */
export const previewLink = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  artifactId: string,
  version: { id: string; entry_path: string },
): Effect.fn.Return<PreviewLink, Error | HttpError> {
  const token = yield* signContentGrant(env, {
    principal: {
      userId: actor.userId!,
      ...(actor.type === "api_key" ? { keyId: actor.id } : {}),
    },
    artifactId,
    versionId: version.id,
    entryPath: version.entry_path,
  });
  return {
    url: new URL(`/raw/session/${token}`, env.CONTENT_URL).toString(),
    expiresAt: new Date(Date.now() + 5 * 60 * 1_000).toISOString(),
  };
});

export const mapArtifact = Effect.fnUntraced(function* (
  env: Env,
  row: AccessibleArtifactRow,
): Effect.fn.Return<Artifact, Error | SqlError | HttpError, D1Client> {
  return mapArtifactRecord(
    env,
    row,
    yield* versionById(row.current_version_id),
    yield* folderSlug(row.folder_id),
    { role: row.role, shared: yield* isShared(row.id) },
  );
});

/** Shared with anyone outside its drive, by name or by link. */
export const isShared = Effect.fnUntraced(function* (
  artifactId: string,
): Effect.fn.Return<boolean, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`SELECT EXISTS(SELECT 1 FROM share WHERE artifact_id = ${artifactId})
         OR EXISTS(SELECT 1 FROM share_link WHERE artifact_id = ${artifactId}) AS shared`.pipe(
    decodeFirst(SharedRow),
  );
  return Boolean(row?.shared);
});

export const folderSlug = Effect.fnUntraced(function* (
  folderId: string,
): Effect.fn.Return<string, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`SELECT slug FROM folder WHERE id = ${folderId}`.pipe(decodeFirst(SlugRow));
  if (!row) return yield* Effect.fail(new HttpError(404, "folder_not_found", "Folder not found."));
  return row.slug;
});

/** The current version's columns, for list queries joining it as `v`. */
export const CURRENT_VERSION_COLUMNS = `v.id AS cv_id, v.number AS cv_number, v.label AS cv_label,
            v.entry_path AS cv_entry_path, v.created_at AS cv_created_at,
            v.created_by_user_id AS cv_created_by_user_id,
            v.created_by_api_key_id AS cv_created_by_api_key_id,
            v.created_by_name AS cv_created_by_name,
            v.file_count AS cv_file_count, v.byte_size AS cv_byte_size,
            v.content_hash AS cv_content_hash,
            v.preview_r2_key AS cv_preview_r2_key`;

export const thumbnailUrl = Effect.fnUntraced(function* (
  env: Env,
  row: ArtifactListRow,
): Effect.fn.Return<string | null, Error | HttpError> {
  return row.cv_preview_r2_key
    ? new URL(
        `/raw/thumbnail/${yield* signThumbnailGrant(env, row.cv_preview_r2_key)}`,
        env.CONTENT_URL,
      ).toString()
    : null;
});

export function joinedCurrentVersion(row: ArtifactListRow): ArtifactVersion | null {
  if (!row.cv_id) return null;
  return mapVersion({
    id: row.cv_id,
    artifact_id: row.id,
    number: row.cv_number!,
    label: row.cv_label!,
    entry_path: row.cv_entry_path!,
    created_at: row.cv_created_at!,
    created_by_user_id: row.cv_created_by_user_id,
    created_by_api_key_id: row.cv_created_by_api_key_id,
    created_by_name: row.cv_created_by_name,
    file_count: row.cv_file_count!,
    byte_size: row.cv_byte_size!,
    content_hash: row.cv_content_hash!,
    preview_r2_key: row.cv_preview_r2_key,
  });
}

/**
 * A document you can open, by id or by slug in the folder you sent, with
 * your role on it. A document shared on its own, outside every folder you
 * can open, is reached by its id; folder-scoped API keys never leave their
 * folder.
 */
export const artifactRow = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  reference: string,
  options: { requireModify?: boolean; includeDraft?: boolean } = {},
): Effect.fn.Return<AccessibleArtifactRow, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  let row =
    yield* sql`SELECT * FROM artifact WHERE folder_id = ${actor.folderId} AND (id = ${reference} OR slug = ${reference}) LIMIT 1`.pipe(
      decodeFirst(ArtifactRow),
    );
  if (!row && !actor.keyScopeId)
    row = yield* sql`SELECT * FROM artifact WHERE id = ${reference}`.pipe(decodeFirst(ArtifactRow));
  const role =
    row && actor.userId
      ? yield* artifactAccess(
          { userId: actor.userId, keyScopeId: actor.keyScopeId },
          row,
          row.folder_id === actor.folderId
            ? ((actor.roles[0] as AccessRole | undefined) ?? null)
            : undefined,
        )
      : null;
  if (
    !row ||
    !role ||
    !canReadWithKey(actor) ||
    (!options.includeDraft && row.state !== "published") ||
    (options.requireModify && !canModify(row, actor))
  ) {
    return yield* Effect.fail(new HttpError(404, "artifact_not_found", "Document not found."));
  }
  return { ...row, role };
});

/** The document, once the actor may change its content. */
export const editableArtifact = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<AccessibleArtifactRow, Error | SqlError | HttpError, D1Client> {
  const row = yield* artifactRow(actor, reference, { requireModify: true });
  yield* evaluate(() => assertCanWrite(onDocument(actor, row), "update"));
  return row;
});

export const audit = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  action: string,
  resourceId: string,
  metadata: unknown,
  folderId: string,
): Effect.fn.Return<void, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  yield* sql`INSERT INTO audit_event
      (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (${crypto.randomUUID()}, ${folderId}, ${actor.type}, ${actor.id}, ${actor.name}, ${action}, 'artifact', ${resourceId}, ${JSON.stringify(metadata)}, ${new Date().toISOString()})`;
});
