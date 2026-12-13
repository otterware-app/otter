import * as Effect from "effect/Effect";
import {
  artifactListResponseSchema,
  artifactResponseSchema,
  createArtifactInputSchema,
  updateArtifactInputSchema,
  moveArtifactInputSchema,
} from "@otter/contracts/drive";
import { assertCanWrite } from "../actor";
import { strongerRole } from "../access";
import { HttpError, json, parseJson } from "../http";
import { folderAccess, type AccessRole } from "../folders";
import { type AuthenticatedActor, type Env } from "../types";
import { attempt } from "@otter/shared/effects";
import {
  type VersionRow,
  type ArtifactListRow,
  onDocument,
  mapArtifactRecord,
  previewLink,
  mapArtifact,
  folderSlug,
  CURRENT_VERSION_COLUMNS,
  thumbnailUrl,
  joinedCurrentVersion,
  artifactRow,
  audit,
} from "./records";

export async function moveArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference, {
    requireModify: true,
  });
  if (actor.type !== "user" || artifact.role !== "owner") {
    throw new HttpError(403, "forbidden", "Only drive owners can move documents.");
  }
  const input = moveArtifactInputSchema.parse(await parseJson(request));
  if (input.folderId === artifact.folder_id) {
    throw new HttpError(400, "same_folder", "The document is already in that folder.");
  }
  const destination = await folderAccess(env, actor.userId!, input.folderId);
  if (destination.role !== "owner")
    throw new HttpError(
      403,
      "destination_forbidden",
      "Only the owner can move documents between folders.",
    );
  const collision = await env.DB.prepare(
    "SELECT id FROM artifact WHERE folder_id = ? AND slug = ? LIMIT 1",
  )
    .bind(input.folderId, artifact.slug)
    .first<{ id: string }>();
  if (collision) {
    throw new HttpError(
      409,
      "slug_exists",
      "That document slug already exists in the destination folder.",
    );
  }
  const pending = await env.DB.prepare(
    "SELECT id FROM artifact_upload WHERE artifact_id = ? AND state = 'pending' LIMIT 1",
  )
    .bind(artifact.id)
    .first<{ id: string }>();
  if (pending) {
    throw new HttpError(
      409,
      "upload_in_progress",
      "Complete or abandon the pending upload before moving this document.",
    );
  }
  const now = new Date().toISOString();
  const metadata = JSON.stringify({
    fromFolderId: artifact.folder_id,
    toFolderId: input.folderId,
  });
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE artifact SET folder_id = ?, owner_user_id = ?, updated_at = ? WHERE id = ? AND folder_id = ?",
    ).bind(input.folderId, destination.ownerUserId, now, artifact.id, artifact.folder_id),
    ...[artifact.folder_id, input.folderId].map((folderId) =>
      env.DB.prepare(
        `INSERT INTO audit_event
          (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, 'artifact.moved', 'artifact', ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        folderId,
        actor.type,
        actor.id,
        actor.name,
        artifact.id,
        metadata,
        now,
      ),
    ),
  ]);
  const destinationActor: AuthenticatedActor = {
    ...actor,
    folderId: input.folderId,
    roles: [destination.role],
    ownerUserId: destination.ownerUserId,
  };
  return showArtifact(env, destinationActor, artifact.id);
}

export async function listArtifacts(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
): Promise<Response> {
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 100);
  const archived = url.searchParams.get("archived");
  const cursor = url.searchParams.get("cursor");
  // An app that opens documents in place asks for their links with the list.
  const withPreview = url.searchParams.get("preview") === "true";
  const conditions = ["a.folder_id = ?", "a.state = 'published'"];
  // The folder's role, raised where a document's own sharing gives you more.
  // Folder-scoped API keys ignore document sharing.
  const bindings: unknown[] = [actor.keyScopeId ? null : actor.userId, actor.folderId];
  if (archived === "only") conditions.push("a.archived_at IS NOT NULL");
  else if (archived !== "true") conditions.push("a.archived_at IS NULL");
  if (cursor) {
    conditions.push("a.updated_at < ?");
    bindings.push(cursor);
  }
  bindings.push(limit + 1);
  const result = await env.DB.prepare(
    `SELECT a.*, ${CURRENT_VERSION_COLUMNS},
            (SELECT CASE max(CASE s.role WHEN 'editor' THEN 2 ELSE 1 END)
                    WHEN 2 THEN 'editor' WHEN 1 THEN 'viewer' END
               FROM share s WHERE s.artifact_id = a.id AND s.user_id = ?)
              AS share_role,
            (EXISTS(SELECT 1 FROM share s WHERE s.artifact_id = a.id)
              OR EXISTS(SELECT 1 FROM share_link l WHERE l.artifact_id = a.id))
              AS is_shared,
            (SELECT f.content_type FROM artifact_file f
              WHERE f.version_id = v.id AND f.path = v.entry_path)
              AS entry_content_type
       FROM artifact a
       LEFT JOIN artifact_version v ON v.id = a.current_version_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY a.updated_at DESC
      LIMIT ?`,
  )
    .bind(...bindings)
    .all<
      ArtifactListRow & {
        share_role: "editor" | "viewer" | null;
        is_shared: number;
        entry_content_type: string | null;
      }
    >();
  const hasMore = result.results.length > limit;
  const rows = result.results.slice(0, limit);
  const activeFolderSlug = await folderSlug(env, actor.folderId);
  const folderRole = (actor.roles[0] as AccessRole | undefined) ?? null;
  const artifacts = await Effect.runPromise(
    Effect.forEach(
      rows,
      (row) =>
        attempt(async () =>
          mapArtifactRecord(env, row, joinedCurrentVersion(row), activeFolderSlug, {
            thumbnailUrl: await thumbnailUrl(env, row),
            role: strongerRole(folderRole, row.share_role) ?? "viewer",
            shared: Boolean(row.is_shared),
            ...(withPreview && row.cv_id
              ? {
                  preview: {
                    ...(await previewLink(env, actor, row.id, {
                      id: row.cv_id,
                      entry_path: row.cv_entry_path!,
                    })),
                    contentType: row.entry_content_type ?? "",
                  },
                }
              : {}),
          }),
        ),
      { concurrency: 8 },
    ),
  );
  return json(
    artifactListResponseSchema.parse({
      data: artifacts,
      pagination: {
        nextCursor: hasMore ? (rows.at(-1)?.updated_at ?? null) : null,
      },
    }),
  );
}

export async function showArtifact(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference);
  return json(artifactResponseSchema.parse({ data: await mapArtifact(env, row) }));
}

export async function createArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
): Promise<Response> {
  assertCanWrite(actor, "create");
  const input = createArtifactInputSchema.parse(await parseJson(request));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO artifact
        (id, folder_id, owner_user_id, created_by_actor_type, created_by_actor_id, slug, title, description, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
    )
      .bind(
        id,
        actor.folderId,
        actor.ownerUserId ?? actor.userId,
        actor.type,
        actor.id,
        input.slug,
        input.title,
        input.description,
        now,
        now,
      )
      .run();
  } catch (error) {
    if (String(error).includes("UNIQUE")) {
      throw new HttpError(409, "slug_exists", "That document slug already exists in this folder.");
    }
    throw error;
  }
  const row = await artifactRow(env, actor, id, {
    requireModify: true,
    includeDraft: true,
  });
  await audit(env, actor, "artifact.created", id, {}, row.folder_id);
  return json(artifactResponseSchema.parse({ data: await mapArtifact(env, row) }), {
    status: 201,
  });
}

export async function updateArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference, { requireModify: true });
  assertCanWrite(onDocument(actor, row), "update");
  const input = updateArtifactInputSchema.parse(await parseJson(request));
  const fields: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(input)) {
    const column = key === "description" || key === "slug" || key === "title" ? key : null;
    if (column) {
      fields.push(`${column} = ?`);
      values.push(value);
    }
  }
  fields.push("updated_at = ?");
  values.push(new Date().toISOString(), row.id);
  try {
    await env.DB.prepare(`UPDATE artifact SET ${fields.join(", ")} WHERE id = ?`)
      .bind(...values)
      .run();
  } catch (error) {
    if (String(error).includes("UNIQUE")) {
      throw new HttpError(409, "slug_exists", "That document slug already exists.");
    }
    throw error;
  }
  await audit(env, actor, "artifact.updated", row.id, input, row.folder_id);
  return showArtifact(env, actor, row.id);
}

export async function archiveArtifact(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
  restore = false,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference, { requireModify: true });
  assertCanWrite(onDocument(actor, row), "archive");
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE artifact SET archived_at = ?, updated_at = ? WHERE id = ?")
    .bind(restore ? null : now, now, row.id)
    .run();
  await audit(
    env,
    actor,
    restore ? "artifact.restored" : "artifact.archived",
    row.id,
    {},
    row.folder_id,
  );
  return showArtifact(env, actor, row.id);
}

export async function promoteVersion(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference, {
    requireModify: true,
  });
  assertCanWrite(onDocument(actor, artifact), "update");
  const input = (await parseJson(request)) as { version?: unknown };
  const number = Number(input.version);
  if (!Number.isInteger(number) || number < 1) {
    throw new HttpError(400, "invalid_version", "Version must be a positive integer.");
  }
  const version = await env.DB.prepare(
    "SELECT * FROM artifact_version WHERE artifact_id = ? AND number = ?",
  )
    .bind(artifact.id, number)
    .first<VersionRow>();
  if (!version) throw new HttpError(404, "version_not_found", "Version not found.");
  await env.DB.prepare("UPDATE artifact SET current_version_id = ?, updated_at = ? WHERE id = ?")
    .bind(version.id, new Date().toISOString(), artifact.id)
    .run();
  await audit(
    env,
    actor,
    "artifact.version_promoted",
    artifact.id,
    { version: number },
    artifact.folder_id,
  );
  return showArtifact(env, actor, artifact.id);
}
