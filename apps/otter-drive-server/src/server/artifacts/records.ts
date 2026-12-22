import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { type Artifact, type ArtifactFile, type ArtifactVersion } from "@otter/contracts/drive";
import { assertCanWrite, canReadWithKey } from "../actor";
import { signContentGrant, signThumbnailGrant } from "../content";
import { artifactAccess } from "../access";
import { HttpError } from "../http";
import { type AccessRole } from "../folders";
import { type AuthenticatedActor, type Env } from "../types";

export interface ArtifactRow {
  id: string;
  folder_id: string;
  owner_user_id: string | null;
  created_by_actor_type: "user" | "api_key";
  created_by_actor_id: string;
  slug: string;
  title: string;
  description: string;
  state: "draft" | "published";
  current_version_id: string | null;
  version_count: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface VersionRow {
  id: string;
  artifact_id: string;
  number: number;
  label: string;
  entry_path: string;
  created_at: string;
  created_by_user_id: string | null;
  created_by_api_key_id: string | null;
  created_by_name: string | null;
  file_count: number;
  byte_size: number;
  content_hash: string;
  preview_r2_key: string | null;
}

/** A document row with your access to it. */
export interface AccessibleArtifactRow extends ArtifactRow {
  role: AccessRole;
}

export interface ArtifactListRow extends ArtifactRow {
  cv_id: string | null;
  cv_number: number | null;
  cv_label: string | null;
  cv_entry_path: string | null;
  cv_created_at: string | null;
  cv_created_by_user_id: string | null;
  cv_created_by_api_key_id: string | null;
  cv_created_by_name: string | null;
  cv_file_count: number | null;
  cv_byte_size: number | null;
  cv_content_hash: string | null;
  cv_preview_r2_key: string | null;
}

export interface FileRow {
  version_id: string;
  path: string;
  content_type: string;
  size: number;
  sha256: string;
  r2_key: string;
  /** Null: Otterware's bucket. */
  storage_backend_id: string | null;
}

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
  env: Env,
  id: string | null,
): Effect.fn.Return<ArtifactVersion | null, Error | HttpError> {
  if (!id) return null;
  const row = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_version WHERE id = ?").bind(id).first<VersionRow>(),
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
): Effect.fn.Return<Artifact, Error | HttpError> {
  return mapArtifactRecord(
    env,
    row,
    yield* versionById(env, row.current_version_id),
    yield* folderSlug(env, row.folder_id),
    { role: row.role, shared: yield* isShared(env, row.id) },
  );
});

/** Shared with anyone outside its drive, by name or by link. */
export const isShared = Effect.fnUntraced(function* (
  env: Env,
  artifactId: string,
): Effect.fn.Return<boolean, Error | HttpError> {
  const row = yield* attempt(() =>
    env.DB.prepare(
      `SELECT EXISTS(SELECT 1 FROM share WHERE artifact_id = ?)
         OR EXISTS(SELECT 1 FROM share_link WHERE artifact_id = ?) AS shared`,
    )
      .bind(artifactId, artifactId)
      .first<{ shared: number }>(),
  );
  return Boolean(row?.shared);
});

export const folderSlug = Effect.fnUntraced(function* (
  env: Env,
  folderId: string,
): Effect.fn.Return<string, Error | HttpError> {
  const row = yield* attempt(() =>
    env.DB.prepare("SELECT slug FROM folder WHERE id = ?").bind(folderId).first<{ slug: string }>(),
  );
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
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
  options: { requireModify?: boolean; includeDraft?: boolean } = {},
): Effect.fn.Return<AccessibleArtifactRow, Error | HttpError> {
  let row = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact WHERE folder_id = ? AND (id = ? OR slug = ?) LIMIT 1")
      .bind(actor.folderId, reference, reference)
      .first<ArtifactRow>(),
  );
  if (!row && !actor.keyScopeId)
    row = yield* attempt(() =>
      env.DB.prepare("SELECT * FROM artifact WHERE id = ?").bind(reference).first<ArtifactRow>(),
    );
  const role =
    row && actor.userId
      ? yield* artifactAccess(
          env,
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
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<AccessibleArtifactRow, Error | HttpError> {
  const row = yield* artifactRow(env, actor, reference, { requireModify: true });
  yield* evaluate(() => assertCanWrite(onDocument(actor, row), "update"));
  return row;
});

export const audit = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  action: string,
  resourceId: string,
  metadata: unknown,
  folderId: string,
): Effect.fn.Return<void, Error | HttpError> {
  yield* attempt(() =>
    env.DB.prepare(
      `INSERT INTO audit_event
      (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'artifact', ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        folderId,
        actor.type,
        actor.id,
        actor.name,
        action,
        resourceId,
        JSON.stringify(metadata),
        new Date().toISOString(),
      )
      .run(),
  );
});
