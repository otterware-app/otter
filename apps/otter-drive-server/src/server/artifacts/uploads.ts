import * as Effect from "effect/Effect";
import {
  completeUploadResponseSchema,
  createUploadInputSchema,
  uploadSessionResponseSchema,
  type CreateUploadInput,
  completeMultipartInputSchema,
} from "@otter/contracts/drive";
import { waitUntil } from "cloudflare:workers";
import { assertCanWrite } from "../actor";
import { HttpError, json, parseJson } from "../http";
import { storageFor, storageResolver, uploadStorageId } from "../storage";
import { generateThumbnail } from "../thumbnails";
import { type AuthenticatedActor, type Env } from "../types";
import { attempt } from "@otter/shared/effects";
import {
  type VersionRow,
  type FileRow,
  onDocument,
  mapVersion,
  mapFile,
  mapArtifact,
  artifactRow,
  audit,
} from "./records";

const MULTIPART_PART_SIZE = 50 * 1024 * 1024;

export interface UploadRow {
  id: string;
  artifact_id: string;
  folder_id: string;
  actor_type: "user" | "api_key";
  actor_id: string;
  actor_name: string;
  version_id: string;
  version_number: number;
  expected_current_version: number | null;
  label: string;
  entry_path: string;
  manifest_json: string;
  state: "pending" | "complete" | "aborted";
  created_at: string;
  expires_at: string;
}

type InternalUploadFile = CreateUploadInput["files"][number] & {
  r2Key: string;
  /** Where the file is being written; absent (older sessions) is Otterware's. */
  storageBackendId?: string | null;
  multipartUploadId?: string;
  inherited?: boolean;
};

export function uploadManifest(upload: UploadRow): InternalUploadFile[] {
  return JSON.parse(upload.manifest_json) as InternalUploadFile[];
}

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

async function loadUpload(env: Env, actor: AuthenticatedActor, id: string): Promise<UploadRow> {
  const row = await env.DB.prepare("SELECT * FROM artifact_upload WHERE id = ?")
    .bind(id)
    .first<UploadRow>();
  // Sessions belong to whoever started them; completing one checks access
  // to the document again.
  if (!row || row.actor_type !== actor.type || row.actor_id !== actor.id) {
    throw new HttpError(404, "upload_not_found", "Upload session not found.");
  }
  if (row.state !== "pending") {
    throw new HttpError(409, "upload_closed", "This upload session is closed.");
  }
  if (new Date(row.expires_at) < new Date()) {
    throw new HttpError(410, "upload_expired", "This upload session expired.");
  }
  return row;
}

export async function createUpload(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference, {
    requireModify: true,
    includeDraft: true,
  });
  assertCanWrite(onDocument(actor, artifact), "update");
  const input = createUploadInputSchema.parse(await parseJson(request));
  if (
    input.expectedCurrentVersion !== undefined &&
    input.expectedCurrentVersion !== artifact.version_count
  ) {
    throw new HttpError(
      409,
      "version_conflict",
      `Current version is ${artifact.version_count}, not ${input.expectedCurrentVersion}.`,
    );
  }
  if (!input.files.some((file) => file.path === input.entryPath)) {
    throw new HttpError(
      400,
      "entry_missing",
      "The entry path is not present in the file manifest.",
    );
  }
  if (new Set(input.files.map((file) => file.path)).size !== input.files.length) {
    throw new HttpError(400, "duplicate_path", "File paths must be unique.");
  }
  let inheritedFiles: FileRow[] = [];
  if (input.baseVersion !== undefined) {
    const base = await env.DB.prepare(
      "SELECT id FROM artifact_version WHERE artifact_id = ? AND number = ?",
    )
      .bind(artifact.id, input.baseVersion)
      .first<{ id: string }>();
    if (!base) throw new HttpError(404, "version_not_found", "Base version not found.");
    const files = await env.DB.prepare(
      "SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path",
    )
      .bind(base.id)
      .all<FileRow>();
    const replaced = new Set(input.files.map((file) => file.path));
    inheritedFiles = files.results.filter((file) => !replaced.has(file.path));
  }
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + 2 * 60 * 60 * 1_000);
  const internalFiles: InternalUploadFile[] = [];
  // The whole version goes to the drive's storage as it is now; changing the
  // drive's storage later doesn't split an upload in progress.
  const storageBackendId = await uploadStorageId(env, artifact.folder_id);
  const storage = storageResolver(env);
  const target = await storage(storageBackendId);
  try {
    for (const file of input.files) {
      const r2Key = `versions/${artifact.id}/${versionId}/${file.path}`;
      const prepared: InternalUploadFile = { ...file, r2Key, storageBackendId };
      internalFiles.push(prepared);
      if (file.size > MULTIPART_PART_SIZE) {
        prepared.multipartUploadId = await target.createMultipart(r2Key, {
          contentType: file.contentType,
          sha256: file.sha256,
        });
      }
    }
    // Every version retains its own immutable object keys. Stream companion
    // files inside the Worker instead of downloading and re-uploading them in
    // UI, from whichever storage holds them to this version's.
    for (const file of inheritedFiles) {
      const source = await (await storage(file.storage_backend_id)).get(file.r2_key);
      if (!source || source.size !== file.size || source.sha256 !== file.sha256) {
        await source?.body.cancel();
        throw new HttpError(
          409,
          "base_file_missing",
          `Base file is missing or incomplete: ${file.path}`,
        );
      }
      const r2Key = `versions/${artifact.id}/${versionId}/${file.path}`;
      internalFiles.push({
        ...mapFile(file),
        r2Key,
        storageBackendId,
        inherited: true,
      });
      await target.put(r2Key, source.body, {
        contentType: file.content_type,
        size: file.size,
        sha256: file.sha256,
      });
    }
    await env.DB.prepare(
      `INSERT INTO artifact_upload
        (id, artifact_id, folder_id, actor_type, actor_id, actor_name, version_id, version_number,
         expected_current_version, label, entry_path, manifest_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        artifact.id,
        artifact.folder_id,
        actor.type,
        actor.id,
        actor.name,
        versionId,
        artifact.version_count + 1,
        input.expectedCurrentVersion ?? null,
        input.label,
        input.entryPath,
        JSON.stringify(internalFiles),
        createdAt.toISOString(),
        expiresAt.toISOString(),
      )
      .run();
  } catch (error) {
    // Preparation failed before the caller received a session. Clean up only
    // this new version's objects; source versions remain untouched.
    await Effect.runPromise(
      Effect.forEach(
        internalFiles,
        (file) =>
          file.multipartUploadId
            ? Effect.ignore(
                attempt(() => target.abortMultipart(file.r2Key, file.multipartUploadId!)),
              )
            : Effect.void,
        { concurrency: 4, discard: true },
      ),
    );
    await target
      .delete(internalFiles.filter((file) => !file.multipartUploadId).map((file) => file.r2Key))
      .catch(() => {});
    throw error;
  }
  return json(
    uploadSessionResponseSchema.parse({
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
    { status: 201 },
  );
}

export async function uploadFile(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
  encodedPath: string,
): Promise<Response> {
  const upload = await loadUpload(env, actor, uploadId);
  const path = decodePath(encodedPath);
  const files = uploadManifest(upload);
  const expected = files.find((file) => file.path === path);
  if (!expected || expected.inherited)
    throw new HttpError(404, "file_not_expected", "Unexpected file path.");
  if (!request.body && expected.size !== 0)
    throw new HttpError(400, "body_required", "File body required.");
  const suppliedHash = request.headers.get("x-content-sha256");
  if (suppliedHash !== expected.sha256) {
    throw new HttpError(400, "hash_mismatch", "File hash does not match manifest.");
  }
  const length = Number(request.headers.get("content-length"));
  if (expected.multipartUploadId) {
    const partNumber = Number(new URL(request.url).searchParams.get("part"));
    const totalParts = Math.ceil(expected.size / MULTIPART_PART_SIZE);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > totalParts) {
      throw new HttpError(400, "invalid_part", "Invalid multipart part number.");
    }
    const expectedLength =
      partNumber === totalParts
        ? expected.size - (partNumber - 1) * MULTIPART_PART_SIZE
        : MULTIPART_PART_SIZE;
    if (!request.body || length !== expectedLength) {
      throw new HttpError(400, "size_mismatch", "Multipart size does not match.");
    }
    const part = await (
      await storageFor(env, expected.storageBackendId)
    ).uploadPart(expected.r2Key, expected.multipartUploadId, partNumber, request.body, length);
    return json({ data: { partNumber: part.partNumber, etag: part.etag } });
  }
  if (length !== expected.size) {
    throw new HttpError(400, "size_mismatch", "File size does not match manifest.");
  }
  await (
    await storageFor(env, expected.storageBackendId)
  ).put(expected.r2Key, request.body ?? new Uint8Array(), {
    contentType: expected.contentType,
    size: expected.size,
    sha256: expected.sha256,
  });
  return new Response(null, { status: 204 });
}

export async function completeMultipartFile(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
  encodedPath: string,
): Promise<Response> {
  const upload = await loadUpload(env, actor, uploadId);
  const path = decodePath(encodedPath);
  const expected = uploadManifest(upload).find((file) => file.path === path);
  if (!expected?.multipartUploadId) {
    throw new HttpError(404, "multipart_not_found", "Multipart upload not found.");
  }
  const parsed = completeMultipartInputSchema.safeParse(await parseJson(request));
  const expectedCount = Math.ceil(expected.size / MULTIPART_PART_SIZE);
  if (
    !parsed.success ||
    parsed.data.parts.length !== expectedCount ||
    parsed.data.parts.some((part, index) => part.partNumber !== index + 1)
  ) {
    throw new HttpError(
      400,
      "invalid_parts",
      "Every multipart upload part must be supplied in order.",
    );
  }
  await (
    await storageFor(env, expected.storageBackendId)
  ).completeMultipart(expected.r2Key, expected.multipartUploadId, parsed.data.parts, {
    contentType: expected.contentType,
    sha256: expected.sha256,
  });
  return new Response(null, { status: 204 });
}

async function manifestHash(files: CreateUploadInput["files"]): Promise<string> {
  const value = files
    .map((file) => `${file.path}\0${file.sha256}\0${file.size}`)
    .sort()
    .join("\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function completeUpload(
  env: Env,
  actor: AuthenticatedActor,
  uploadId: string,
): Promise<Response> {
  const upload = await loadUpload(env, actor, uploadId);
  const artifact = await artifactRow(env, actor, upload.artifact_id, {
    requireModify: true,
    includeDraft: true,
  });
  // Access may have changed since the upload started.
  assertCanWrite(onDocument(actor, artifact), "update");
  if (artifact.version_count !== upload.version_number - 1) {
    throw new HttpError(
      409,
      "version_conflict",
      "Another version was published while this upload was in progress. Start a new push.",
    );
  }
  const files = uploadManifest(upload);
  const storage = storageResolver(env);
  await Effect.runPromise(
    Effect.forEach(
      files,
      (file) =>
        attempt(async () => {
          const object = await (await storage(file.storageBackendId)).head(file.r2Key);
          if (!object || object.size !== file.size || object.sha256 !== file.sha256) {
            throw new HttpError(
              409,
              "upload_incomplete",
              `File is missing or incomplete: ${file.path}`,
            );
          }
        }),
      { concurrency: 6, discard: true },
    ),
  );
  const now = new Date().toISOString();
  const byteSize = files.reduce((total, file) => total + file.size, 0);
  const contentHash = await manifestHash(files);
  const statements = [
    env.DB.prepare(
      `INSERT INTO artifact_version
        (id, artifact_id, number, label, entry_path, created_at, created_by_user_id, created_by_api_key_id,
         created_by_name, file_count, byte_size, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      upload.version_id,
      artifact.id,
      upload.version_number,
      upload.label,
      upload.entry_path,
      now,
      actor.userId,
      actor.type === "api_key" ? actor.id : null,
      actor.name,
      files.length,
      byteSize,
      contentHash,
    ),
    ...files.map((file) =>
      env.DB.prepare(
        `INSERT INTO artifact_file (version_id, path, content_type, size, sha256, r2_key, storage_backend_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        upload.version_id,
        file.path,
        file.contentType,
        file.size,
        file.sha256,
        file.r2Key,
        file.storageBackendId ?? null,
      ),
    ),
    env.DB.prepare(
      `UPDATE artifact
       SET state = 'published', current_version_id = ?, version_count = ?, updated_at = ?
       WHERE id = ? AND version_count = ?`,
    ).bind(upload.version_id, upload.version_number, now, artifact.id, artifact.version_count),
    env.DB.prepare("UPDATE artifact_upload SET state = 'complete' WHERE id = ?").bind(upload.id),
  ];
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (String(error).includes("UNIQUE")) {
      throw new HttpError(
        409,
        "version_conflict",
        "Another version was published while this upload was finalizing.",
      );
    }
    throw error;
  }
  await audit(
    env,
    actor,
    "artifact.version_published",
    artifact.id,
    { version: upload.version_number, versionId: upload.version_id },
    artifact.folder_id,
  );
  const updatedRow = await artifactRow(env, actor, artifact.id);
  const version = await env.DB.prepare("SELECT * FROM artifact_version WHERE id = ?")
    .bind(upload.version_id)
    .first<VersionRow>();
  if (!version) throw new Error("Published version could not be loaded");
  waitUntil(
    generateThumbnail(env, artifact.id, version.id, version.entry_path).catch((error: unknown) => {
      console.error("Document thumbnail generation failed", error);
    }),
  );
  return json(
    completeUploadResponseSchema.parse({
      data: {
        artifact: await mapArtifact(env, updatedRow),
        version: mapVersion(version),
      },
    }),
    { status: 201 },
  );
}
