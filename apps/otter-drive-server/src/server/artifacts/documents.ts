import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  artifactListResponseSchema,
  artifactResponseSchema,
  createArtifactInputSchema,
  updateArtifactInputSchema,
  moveArtifactInputSchema,
} from "@otter/contracts/drive";
import { decodeFirst, decodeRows } from "../database";
import { assertCanWrite } from "../actor";
import { strongerRole } from "../access";
import { HttpError, json, parseJson, requestBody } from "../http";
import { folderAccess, type AccessRole } from "../folders";
import { type AuthenticatedActor, type Env } from "../types";
import {
  VersionRow,
  ArtifactListRow,
  onDocument,
  mapArtifactRecord,
  previewLink,
  mapArtifact,
  folderSlug,
  CURRENT_VERSION_COLUMNS,
  thumbnailUrl,
  joinedCurrentVersion,
  artifactRow,
  editableArtifact,
  audit,
} from "./records";

const IdRow = S.Struct({ id: S.String });
const ListedArtifactRow = S.Struct({
  ...ArtifactListRow.fields,
  share_role: S.NullOr(S.Literals(["editor", "viewer"])),
  is_shared: S.Number,
  entry_content_type: S.NullOr(S.String),
});

const readArtifactListResponse = S.decodeUnknownSync(artifactListResponseSchema, { errors: "all" });
const readUpdateArtifactInput = requestBody(updateArtifactInputSchema);
const readCreateArtifactInput = requestBody(createArtifactInputSchema);
const readArtifactResponse = S.decodeUnknownEffect(artifactResponseSchema, { errors: "all" });
const readMoveArtifactInput = requestBody(moveArtifactInputSchema);
const readVersion = S.decodeUnknownOption(S.Struct({ version: S.optional(S.Unknown) }));

export const moveArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* artifactRow(actor, reference, {
    requireModify: true,
  });
  if (actor.type !== "user" || artifact.role !== "owner") {
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Only drive owners can move documents."),
    );
  }
  const input = yield* readMoveArtifactInput(request);
  if (input.folderId === artifact.folder_id) {
    return yield* Effect.fail(
      new HttpError(400, "same_folder", "The document is already in that folder."),
    );
  }
  const destination = yield* folderAccess(actor.userId!, input.folderId);
  if (destination.role !== "owner")
    return yield* Effect.fail(
      new HttpError(
        403,
        "destination_forbidden",
        "Only the owner can move documents between folders.",
      ),
    );
  const collision =
    yield* sql`SELECT id FROM artifact WHERE folder_id = ${input.folderId} AND slug = ${artifact.slug} LIMIT 1`.pipe(
      decodeFirst(IdRow),
    );
  if (collision) {
    return yield* Effect.fail(
      new HttpError(
        409,
        "slug_exists",
        "That document slug already exists in the destination folder.",
      ),
    );
  }
  const pending =
    yield* sql`SELECT id FROM artifact_upload WHERE artifact_id = ${artifact.id} AND state = 'pending' LIMIT 1`.pipe(
      decodeFirst(IdRow),
    );
  if (pending) {
    return yield* Effect.fail(
      new HttpError(
        409,
        "upload_in_progress",
        "Complete or abandon the pending upload before moving this document.",
      ),
    );
  }
  const now = new Date().toISOString();
  const metadata = JSON.stringify({
    fromFolderId: artifact.folder_id,
    toFolderId: input.folderId,
  });
  yield* sql.batch([
    sql`UPDATE artifact SET folder_id = ${input.folderId}, owner_user_id = ${destination.ownerUserId}, updated_at = ${now} WHERE id = ${artifact.id} AND folder_id = ${artifact.folder_id}`,
    ...[artifact.folder_id, input.folderId].map(
      (folderId) =>
        sql`INSERT INTO audit_event
          (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
         VALUES (${crypto.randomUUID()}, ${folderId}, ${actor.type}, ${actor.id}, ${actor.name}, 'artifact.moved', 'artifact', ${artifact.id}, ${metadata}, ${now})`,
    ),
  ]);
  const destinationActor: AuthenticatedActor = {
    ...actor,
    folderId: input.folderId,
    roles: [destination.role],
    ownerUserId: destination.ownerUserId,
  };
  return yield* showArtifact(env, destinationActor, artifact.id);
});

export const listArtifacts = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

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
  const result = yield* sql
    .unsafe(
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
      bindings,
    )
    .pipe(decodeRows(ListedArtifactRow));
  const hasMore = result.length > limit;
  const rows = result.slice(0, limit);
  const activeFolderSlug = yield* folderSlug(actor.folderId);
  const folderRole = (actor.roles[0] as AccessRole | undefined) ?? null;
  const artifacts = yield* Effect.forEach(
    rows,
    (row) =>
      Effect.gen(function* () {
        return mapArtifactRecord(env, row, joinedCurrentVersion(row), activeFolderSlug, {
          thumbnailUrl: yield* thumbnailUrl(env, row),
          role: strongerRole(folderRole, row.share_role) ?? "viewer",
          shared: Boolean(row.is_shared),
          ...(withPreview && row.cv_id
            ? {
                preview: {
                  ...(yield* previewLink(env, actor, row.id, {
                    id: row.cv_id,
                    entry_path: row.cv_entry_path!,
                  })),
                  contentType: row.entry_content_type ?? "",
                },
              }
            : {}),
        });
      }),
    { concurrency: 8 },
  );
  return json(
    yield* evaluate(() =>
      readArtifactListResponse({
        data: artifacts,
        pagination: {
          nextCursor: hasMore ? (rows.at(-1)?.updated_at ?? null) : null,
        },
      }),
    ),
  );
});

export const showArtifact = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const row = yield* artifactRow(actor, reference);
  return json(yield* readArtifactResponse({ data: yield* mapArtifact(env, row) }));
});

export const createArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  yield* evaluate(() => assertCanWrite(actor, "create"));
  const input = yield* readCreateArtifactInput(request);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  yield* sql`INSERT INTO artifact
        (id, folder_id, owner_user_id, created_by_actor_type, created_by_actor_id, slug, title, description, state, created_at, updated_at)
       VALUES (${id}, ${actor.folderId}, ${actor.ownerUserId ?? actor.userId}, ${actor.type}, ${actor.id}, ${input.slug}, ${input.title}, ${input.description}, 'draft', ${now}, ${now})`.pipe(
    Effect.mapError((error) =>
      String(error.reason.cause).includes("UNIQUE")
        ? new HttpError(409, "slug_exists", "That document slug already exists in this folder.")
        : error,
    ),
  );
  const row = yield* artifactRow(actor, id, {
    requireModify: true,
    includeDraft: true,
  });
  yield* audit(actor, "artifact.created", id, {}, row.folder_id);
  return json(yield* readArtifactResponse({ data: yield* mapArtifact(env, row) }), {
    status: 201,
  });
});

export const updateArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* editableArtifact(actor, reference);
  const input = yield* readUpdateArtifactInput(request);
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
  yield* sql
    .unsafe(`UPDATE artifact SET ${fields.join(", ")} WHERE id = ?`, values)
    .pipe(
      Effect.mapError((error) =>
        String(error.reason.cause).includes("UNIQUE")
          ? new HttpError(409, "slug_exists", "That document slug already exists.")
          : error,
      ),
    );
  yield* audit(actor, "artifact.updated", row.id, input, row.folder_id);
  return yield* showArtifact(env, actor, row.id);
});

export const archiveArtifact = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
  restore = false,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* artifactRow(actor, reference, { requireModify: true });
  yield* evaluate(() => assertCanWrite(onDocument(actor, row), "archive"));
  const now = new Date().toISOString();
  yield* sql`UPDATE artifact SET archived_at = ${restore ? null : now}, updated_at = ${now} WHERE id = ${row.id}`;
  yield* audit(
    actor,
    restore ? "artifact.restored" : "artifact.archived",
    row.id,
    {},
    row.folder_id,
  );
  return yield* showArtifact(env, actor, row.id);
});

export const promoteVersion = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* editableArtifact(actor, reference);
  const input = readVersion(yield* parseJson(request));
  const number = Number(Option.getOrUndefined(input)?.version);
  if (!Number.isInteger(number) || number < 1) {
    return yield* Effect.fail(
      new HttpError(400, "invalid_version", "Version must be a positive integer."),
    );
  }
  const version =
    yield* sql`SELECT * FROM artifact_version WHERE artifact_id = ${artifact.id} AND number = ${number}`.pipe(
      decodeFirst(VersionRow),
    );
  if (!version)
    return yield* Effect.fail(new HttpError(404, "version_not_found", "Version not found."));
  yield* sql`UPDATE artifact SET current_version_id = ${version.id}, updated_at = ${new Date().toISOString()} WHERE id = ${artifact.id}`;
  yield* audit(
    actor,
    "artifact.version_promoted",
    artifact.id,
    { version: number },
    artifact.folder_id,
  );
  return yield* showArtifact(env, actor, artifact.id);
});
