import * as Option from "effect/Option";
import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Struct from "effect/Struct";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  artifactFileSchema,
  completeUploadResponseSchema,
  createUploadInputSchema,
  uploadSessionResponseSchema,
  type CreateUploadInput,
  completeMultipartInputSchema,
} from "@otter/contracts/drive";
import { waitUntil } from "cloudflare:workers";
import { decodeFirst, decodeRows } from "../database";
import { assertCanWrite } from "../actor";
import { HttpError, json, parseJson, requestBody } from "../http";
import { storageFor, storageResolver, uploadStorageId } from "../storage";
import { generateThumbnail } from "../thumbnails";
import { type AuthenticatedActor, type Env } from "../types";
import {
  VersionRow,
  FileRow,
  onDocument,
  mapVersion,
  mapFile,
  mapArtifact,
  artifactRow,
  audit,
} from "./records";

const IdRow = S.Struct({ id: S.String });

const readUploadSessionResponse = S.decodeUnknownSync(uploadSessionResponseSchema, {
  errors: "all",
});
const readCompleteUploadResponse = S.decodeUnknownEffect(completeUploadResponseSchema, {
  errors: "all",
});
const readCreateUploadInput = requestBody(createUploadInputSchema);

const MULTIPART_PART_SIZE = 50 * 1024 * 1024;

const storedFile = S.StructWithRest(
  S.Struct({
    ...artifactFileSchema.fields,
    r2Key: S.String,
    storageBackendId: S.optional(S.NullOr(S.String)),
    multipartUploadId: S.mutableKey(S.optional(S.String)),
    inherited: S.optional(S.Boolean),
  }),
  [S.Record(recordKey, S.Unknown)],
);
type InternalUploadFile = typeof storedFile.Type;
const cleanupFile = S.StructWithRest(
  storedFile.schema.mapFields(Struct.pick(["r2Key", "storageBackendId", "multipartUploadId"])),
  storedFile.records,
);
const UploadRow = S.Struct({
  id: S.String,
  artifact_id: S.String,
  folder_id: S.String,
  actor_type: S.Literals(["user", "api_key"]),
  actor_id: S.String,
  actor_name: S.String,
  version_id: S.String,
  version_number: S.Number,
  expected_current_version: S.NullOr(S.Number),
  label: S.String,
  entry_path: S.String,
  manifest_json: S.NullOr(S.fromJsonString(S.mutable(S.Array(storedFile)))).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
  ),
  state: S.Literals(["pending", "complete", "aborted"]),
  created_at: S.String,
  expires_at: S.String,
});
type UploadRow = typeof UploadRow.Type;
export const CleanupRow = S.Struct({ manifest_json: S.fromJsonString(S.Array(cleanupFile)) });
const readParts = S.decodeUnknownResult(completeMultipartInputSchema);

function encodePath(path: string): string {
  return btoa(unescape(encodeURIComponent(path)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodePath(value: string): string {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return decodeURIComponent(escape(atob(normalized)));
}

const loadUpload = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  id: string,
): Effect.fn.Return<UploadRow, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* sql`SELECT * FROM artifact_upload WHERE id = ${id}`.pipe(
    decodeFirst(UploadRow),
  );
  // Sessions belong to whoever started them; completing one checks access
  // to the document again.
  if (!row || row.actor_type !== actor.type || row.actor_id !== actor.id) {
    return yield* Effect.fail(new HttpError(404, "upload_not_found", "Upload session not found."));
  }
  if (row.state !== "pending") {
    return yield* Effect.fail(
      new HttpError(409, "upload_closed", "This upload session is closed."),
    );
  }
  if (new Date(row.expires_at) < new Date()) {
    return yield* Effect.fail(new HttpError(410, "upload_expired", "This upload session expired."));
  }
  return row;
});

// Only surface an unreadable manifest after checking ownership, expiry and access.
const uploadManifest = (upload: UploadRow) =>
  upload.manifest_json === null
    ? Effect.fail(new Error("Invalid upload manifest"))
    : Effect.succeed(upload.manifest_json);

const uploadedFile = Effect.fnUntraced(function* (
  actor: AuthenticatedActor,
  uploadId: string,
  encodedPath: string,
) {
  const upload = yield* loadUpload(actor, uploadId);
  const path = yield* evaluate(() => decodePath(encodedPath));
  const files = yield* uploadManifest(upload);
  return files.find((file) => file.path === path);
});

export const createUpload = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* artifactRow(actor, reference, {
    requireModify: true,
    includeDraft: true,
  });
  yield* evaluate(() => assertCanWrite(onDocument(actor, artifact), "update"));
  const input = yield* readCreateUploadInput(request);
  if (
    input.expectedCurrentVersion !== undefined &&
    input.expectedCurrentVersion !== artifact.version_count
  ) {
    return yield* Effect.fail(
      new HttpError(
        409,
        "version_conflict",
        `Current version is ${artifact.version_count}, not ${input.expectedCurrentVersion}.`,
      ),
    );
  }
  if (!input.files.some((file) => file.path === input.entryPath)) {
    return yield* Effect.fail(
      new HttpError(400, "entry_missing", "The entry path is not present in the file manifest."),
    );
  }
  if (new Set(input.files.map((file) => file.path)).size !== input.files.length) {
    return yield* Effect.fail(new HttpError(400, "duplicate_path", "File paths must be unique."));
  }
  let inheritedFiles: FileRow[] = [];
  if (input.baseVersion !== undefined) {
    const base =
      yield* sql`SELECT id FROM artifact_version WHERE artifact_id = ${artifact.id} AND number = ${input.baseVersion}`.pipe(
        decodeFirst(IdRow),
      );
    if (!base)
      return yield* Effect.fail(new HttpError(404, "version_not_found", "Base version not found."));
    const files =
      yield* sql`SELECT * FROM artifact_file WHERE version_id = ${base.id} ORDER BY path`.pipe(
        decodeRows(FileRow),
      );
    const replaced = new Set(input.files.map((file) => file.path));
    inheritedFiles = files.filter((file) => !replaced.has(file.path));
  }
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + 2 * 60 * 60 * 1_000);
  const internalFiles: InternalUploadFile[] = [];
  // The whole version goes to the drive's storage as it is now; changing the
  // drive's storage later doesn't split an upload in progress.
  const storageBackendId = yield* uploadStorageId(artifact.folder_id);
  const storage = yield* storageResolver(env);
  const target = yield* storage(storageBackendId);
  yield* Effect.gen(function* () {
    const sql = yield* D1Client;

    for (const file of input.files) {
      const r2Key = `versions/${artifact.id}/${versionId}/${file.path}`;
      const prepared: InternalUploadFile = { ...file, r2Key, storageBackendId };
      internalFiles.push(prepared);
      if (file.size > MULTIPART_PART_SIZE) {
        prepared.multipartUploadId = yield* target.createMultipart(r2Key, {
          contentType: file.contentType,
          sha256: file.sha256,
        });
      }
    }
    // Every version retains its own immutable object keys. Stream companion
    // files inside the Worker instead of downloading and re-uploading them in
    // UI, from whichever storage holds them to this version's.
    for (const file of inheritedFiles) {
      const source = yield* (yield* storage(file.storage_backend_id)).get(file.r2_key);
      if (!source || source.size !== file.size || source.sha256 !== file.sha256) {
        yield* attempt(async () => source?.body.cancel());
        return yield* Effect.fail(
          new HttpError(
            409,
            "base_file_missing",
            `Base file is missing or incomplete: ${file.path}`,
          ),
        );
      }
      const r2Key = `versions/${artifact.id}/${versionId}/${file.path}`;
      internalFiles.push({
        ...mapFile(file),
        r2Key,
        storageBackendId,
        inherited: true,
      });
      yield* target.put(r2Key, source.body, {
        contentType: file.content_type,
        size: file.size,
        sha256: file.sha256,
      });
    }
    yield* sql`INSERT INTO artifact_upload
        (id, artifact_id, folder_id, actor_type, actor_id, actor_name, version_id, version_number,
         expected_current_version, label, entry_path, manifest_json, created_at, expires_at)
       VALUES (${id}, ${artifact.id}, ${artifact.folder_id}, ${actor.type}, ${actor.id}, ${actor.name}, ${versionId}, ${artifact.version_count + 1}, ${input.expectedCurrentVersion ?? null}, ${input.label}, ${input.entryPath}, ${JSON.stringify(internalFiles)}, ${createdAt.toISOString()}, ${expiresAt.toISOString()})`;
  }).pipe(
    Effect.onError(() =>
      Effect.gen(function* () {
        // Preparation failed before the caller received a session. Clean up only
        // this new version's objects; source versions remain untouched.
        yield* Effect.forEach(
          internalFiles,
          (file) =>
            file.multipartUploadId
              ? Effect.ignore(target.abortMultipart(file.r2Key, file.multipartUploadId!))
              : Effect.void,
          { concurrency: 4, discard: true },
        );
        yield* target
          .delete(internalFiles.filter((file) => !file.multipartUploadId).map((file) => file.r2Key))
          .pipe(Effect.ignore);
      }),
    ),
    Effect.uninterruptible,
  );
  return json(
    yield* evaluate(() =>
      readUploadSessionResponse({
        data: {
          id,
          artifactId: artifact.id,
          expiresAt: expiresAt.toISOString(),
          files: internalFiles
            .filter((file) => !file.inherited)
            .map((file) => ({
              path: file.path,
              uploadUrl: new URL(
                `/api/v1/uploads/${id}/files/${encodePath(file.path)}`,
                env.APP_URL,
              ).toString(),
              multipart: Boolean(file.multipartUploadId),
              ...(file.multipartUploadId ? { partSize: MULTIPART_PART_SIZE } : {}),
            })),
        },
      }),
    ),
    { status: 201 },
  );
});

export const uploadFile = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
  encodedPath: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const expected = yield* uploadedFile(actor, uploadId, encodedPath);
  if (!expected || expected.inherited)
    return yield* Effect.fail(new HttpError(404, "file_not_expected", "Unexpected file path."));
  if (!request.body && expected.size !== 0)
    return yield* Effect.fail(new HttpError(400, "body_required", "File body required."));
  const suppliedHash = request.headers.get("x-content-sha256");
  if (suppliedHash !== expected.sha256) {
    return yield* Effect.fail(
      new HttpError(400, "hash_mismatch", "File hash does not match manifest."),
    );
  }
  const length = Number(request.headers.get("content-length"));
  if (expected.multipartUploadId) {
    const partNumber = Number(new URL(request.url).searchParams.get("part"));
    const totalParts = Math.ceil(expected.size / MULTIPART_PART_SIZE);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > totalParts) {
      return yield* Effect.fail(
        new HttpError(400, "invalid_part", "Invalid multipart part number."),
      );
    }
    const expectedLength =
      partNumber === totalParts
        ? expected.size - (partNumber - 1) * MULTIPART_PART_SIZE
        : MULTIPART_PART_SIZE;
    if (!request.body || length !== expectedLength) {
      return yield* Effect.fail(
        new HttpError(400, "size_mismatch", "Multipart size does not match."),
      );
    }
    const part = yield* (yield* storageFor(env, expected.storageBackendId)).uploadPart(
      expected.r2Key,
      expected.multipartUploadId,
      partNumber,
      request.body,
      length,
    );
    return json({ data: { partNumber: part.partNumber, etag: part.etag } });
  }
  if (length !== expected.size) {
    return yield* Effect.fail(
      new HttpError(400, "size_mismatch", "File size does not match manifest."),
    );
  }
  yield* (yield* storageFor(env, expected.storageBackendId)).put(
    expected.r2Key,
    request.body ?? new Uint8Array(),
    {
      contentType: expected.contentType,
      size: expected.size,
      sha256: expected.sha256,
    },
  );
  return new Response(null, { status: 204 });
});

export const completeMultipartFile = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
  encodedPath: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const expected = yield* uploadedFile(actor, uploadId, encodedPath);
  if (!expected?.multipartUploadId) {
    return yield* Effect.fail(
      new HttpError(404, "multipart_not_found", "Multipart upload not found."),
    );
  }
  const parsed = readParts(yield* parseJson(request));
  const expectedCount = Math.ceil(expected.size / MULTIPART_PART_SIZE);
  if (
    parsed._tag === "Failure" ||
    parsed.success.parts.length !== expectedCount ||
    parsed.success.parts.some((part, index) => part.partNumber !== index + 1)
  ) {
    return yield* Effect.fail(
      new HttpError(400, "invalid_parts", "Every multipart upload part must be supplied in order."),
    );
  }
  yield* (yield* storageFor(env, expected.storageBackendId)).completeMultipart(
    expected.r2Key,
    expected.multipartUploadId,
    parsed.success.parts,
    {
      contentType: expected.contentType,
      sha256: expected.sha256,
    },
  );
  return new Response(null, { status: 204 });
});

const manifestHash = Effect.fnUntraced(function* (
  files: CreateUploadInput["files"],
): Effect.fn.Return<string, Error | HttpError> {
  const value = files
    .map((file) => `${file.path}\0${file.sha256}\0${file.size}`)
    .sort()
    .join("\n");
  const digest = yield* attempt(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
});

export const completeUpload = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const upload = yield* loadUpload(actor, uploadId);
  const artifact = yield* artifactRow(actor, upload.artifact_id, {
    requireModify: true,
    includeDraft: true,
  });
  // Access may have changed since the upload started.
  yield* evaluate(() => assertCanWrite(onDocument(actor, artifact), "update"));
  if (artifact.version_count !== upload.version_number - 1) {
    return yield* Effect.fail(
      new HttpError(
        409,
        "version_conflict",
        "Another version was published while this upload was in progress. Start a new push.",
      ),
    );
  }
  const files = yield* uploadManifest(upload);
  const storage = yield* storageResolver(env);
  yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const object = yield* (yield* storage(file.storageBackendId)).head(file.r2Key);
        if (!object || object.size !== file.size || object.sha256 !== file.sha256) {
          return yield* Effect.fail(
            new HttpError(409, "upload_incomplete", `File is missing or incomplete: ${file.path}`),
          );
        }
      }),
    { concurrency: 6, discard: true },
  );
  const now = new Date().toISOString();
  const byteSize = files.reduce((total, file) => total + file.size, 0);
  const contentHash = yield* manifestHash(files);
  const statements = [
    sql`INSERT INTO artifact_version
        (id, artifact_id, number, label, entry_path, created_at, created_by_user_id, created_by_api_key_id,
         created_by_name, file_count, byte_size, content_hash)
       VALUES (${upload.version_id}, ${artifact.id}, ${upload.version_number}, ${upload.label}, ${upload.entry_path}, ${now}, ${actor.userId}, ${actor.type === "api_key" ? actor.id : null}, ${actor.name}, ${files.length}, ${byteSize}, ${contentHash})`,
    ...files.map(
      (file) =>
        sql`INSERT INTO artifact_file (version_id, path, content_type, size, sha256, r2_key, storage_backend_id)
         VALUES (${upload.version_id}, ${file.path}, ${file.contentType}, ${file.size}, ${file.sha256}, ${file.r2Key}, ${file.storageBackendId ?? null})`,
    ),
    sql`UPDATE artifact
       SET state = 'published', current_version_id = ${upload.version_id}, version_count = ${upload.version_number}, updated_at = ${now}
       WHERE id = ${artifact.id} AND version_count = ${artifact.version_count}`,
    sql`UPDATE artifact_upload SET state = 'complete' WHERE id = ${upload.id}`,
  ];
  yield* sql
    .batch(statements)
    .pipe(
      Effect.mapError((error) =>
        String(error.reason.cause).includes("UNIQUE")
          ? new HttpError(
              409,
              "version_conflict",
              "Another version was published while this upload was finalizing.",
            )
          : error,
      ),
    );
  yield* audit(
    actor,
    "artifact.version_published",
    artifact.id,
    { version: upload.version_number, versionId: upload.version_id },
    artifact.folder_id,
  );
  const updatedRow = yield* artifactRow(actor, artifact.id);
  const version = yield* sql`SELECT * FROM artifact_version WHERE id = ${upload.version_id}`.pipe(
    decodeFirst(VersionRow),
  );
  if (!version) return yield* Effect.fail(new Error("Published version could not be loaded"));
  waitUntil(
    Effect.runPromiseWith(yield* Effect.context<D1Client>())(
      generateThumbnail(env, artifact.id, version.id, version.entry_path).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            console.error("Document thumbnail generation failed", error);
          }),
        ),
      ),
    ),
  );
  return json(
    yield* readCompleteUploadResponse({
      data: {
        artifact: yield* mapArtifact(env, updatedRow),
        version: mapVersion(version),
      },
    }),
    { status: 201 },
  );
});
