import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  createStorageBackendInputSchema,
  driveStorageResponseSchema,
  storageBackendResponseSchema,
  updateDriveStorageInputSchema,
  type StorageBackend,
  storageLocationSchema,
  type StorageLocation,
} from "@otter/contracts/drive";
import { folderAccess } from "./folders";
import { HttpError, json, requestBody } from "./http";
import { driverFor, probeStorage, storageFor, type StorageBackendRow } from "./storage";
import { openCredentials, sealCredentials } from "./storage/credentials";
import type { AuthenticatedActor, Env } from "./types";

const readDriveStorageResponse = S.decodeUnknownSync(driveStorageResponseSchema, { errors: "all" });
const readStorageLocation = S.decodeUnknownSync(storageLocationSchema, { errors: "all" });
const readUpdateDriveStorageInput = requestBody(updateDriveStorageInputSchema);
const readStorageBackendResponse = S.decodeUnknownEffect(storageBackendResponseSchema, {
  errors: "all",
});
const readCreateStorageBackendInput = requestBody(createStorageBackendInputSchema);

/**
 * A drive's storage (`/api/v1/folders/<drive>/storage`): the buckets it's
 * connected to, and which one new uploads go to. Only the drive's owner, as
 * a person (never an API key), sees or changes it. A bucket is checked with
 * a write, read and delete before it's saved; its credentials are sealed and
 * never returned.
 *
 * Files stay where they were written: switching the default only moves new
 * uploads, and a bucket can't be removed while any file is stored in it.
 */

const rotateCredentialsSchema = S.Struct({
  name: S.optional(S.Trim.check(S.isBetweenLength(1, 80))),
  accessKeyId: S.optional(S.Trim.check(S.isBetweenLength(1, 4096))),
  secretAccessKey: S.optional(S.Trim.check(S.isBetweenLength(1, 4096))),
  accountKey: S.optional(S.Trim.check(S.isBetweenLength(1, 4096))),
  sasToken: S.optional(S.Trim.check(S.isBetweenLength(1, 4096))),
});
const readRotateCredentials = requestBody(rotateCredentialsSchema);
const assertDriveOwner = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
) {
  if (actor.type !== "user" || !actor.userId)
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Sign in as the drive’s owner to manage its storage."),
    );
  const access = yield* folderAccess(env, actor.userId, driveId);
  if (access.driveId !== driveId)
    return yield* Effect.fail(
      new HttpError(400, "not_a_drive", "Storage belongs to a drive, not to a folder inside one."),
    );
  if (access.role !== "owner")
    return yield* Effect.fail(
      new HttpError(403, "forbidden", "Only the drive’s owner can manage its storage."),
    );
});

/** Custom endpoints must be HTTPS, except against a local dev server. */
function assertEndpoint(env: Env, endpoint: string | undefined) {
  if (!endpoint) return;
  const url = new URL(endpoint);
  const local = new URL(env.APP_URL).hostname === "localhost";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    throw new HttpError(400, "insecure_endpoint", "The storage endpoint must use HTTPS.");
  if (url.username || url.password || url.search || url.hash)
    throw new HttpError(
      400,
      "invalid_endpoint",
      "Give the endpoint without credentials, query or fragment.",
    );
}

function locationAndCredentials(input: typeof createStorageBackendInputSchema.Type): {
  location: StorageLocation;
  credentials: Record<string, string>;
} {
  switch (input.provider) {
    case "s3":
      return {
        location: {
          provider: "s3",
          bucket: input.bucket,
          region: input.region,
          endpoint: input.endpoint ?? null,
          pathStyle: input.pathStyle ?? Boolean(input.endpoint),
          prefix: input.prefix ?? "",
        },
        credentials: {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
        },
      };
    case "gcs":
      return {
        location: {
          provider: "gcs",
          bucket: input.bucket,
          prefix: input.prefix ?? "",
        },
        credentials: {
          accessKeyId: input.accessKeyId,
          secretAccessKey: input.secretAccessKey,
        },
      };
    case "azure":
      return {
        location: {
          provider: "azure",
          account: input.account,
          container: input.container,
          endpoint: input.endpoint ?? null,
          prefix: input.prefix ?? "",
        },
        credentials: input.accountKey
          ? { accountKey: input.accountKey }
          : { sasToken: input.sasToken! },
      };
  }
}

interface BackendListRow extends StorageBackendRow {
  file_count: number;
  byte_size: number;
  is_default: number;
}

function mapBackend(row: BackendListRow): StorageBackend {
  return {
    id: row.id,
    name: row.name,
    location: readStorageLocation(JSON.parse(row.location_json)),
    isDefault: Boolean(row.is_default),
    fileCount: row.file_count,
    byteSize: row.byte_size,
    createdAt: row.created_at,
    verifiedAt: row.verified_at,
  };
}

const BACKEND_COLUMNS = `b.*,
  (SELECT count(*) FROM artifact_file f WHERE f.storage_backend_id = b.id) AS file_count,
  (SELECT coalesce(sum(f.size), 0) FROM artifact_file f WHERE f.storage_backend_id = b.id) AS byte_size,
  (SELECT count(*) FROM folder d WHERE d.id = b.drive_id AND d.storage_backend_id = b.id) AS is_default`;

const backendRow = Effect.fnUntraced(function* (
  env: Env,
  driveId: string,
  backendId: string,
): Effect.fn.Return<BackendListRow, Error | HttpError> {
  const row = yield* attempt(() =>
    env.DB.prepare(
      `SELECT ${BACKEND_COLUMNS} FROM storage_backend b WHERE b.id = ? AND b.drive_id = ?`,
    )
      .bind(backendId, driveId)
      .first<BackendListRow>(),
  );
  if (!row)
    return yield* Effect.fail(new HttpError(404, "storage_not_found", "Storage not found."));
  return row;
});

const audit = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
  action: string,
  backendId: string,
  metadata: Record<string, unknown>,
) {
  yield* attempt(() =>
    env.DB.prepare(
      `INSERT INTO audit_event
      (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'storage_backend', ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        driveId,
        actor.type,
        actor.id,
        actor.name,
        action,
        backendId,
        JSON.stringify(metadata),
        new Date().toISOString(),
      )
      .run(),
  );
});

const listStorage = Effect.fnUntraced(function* (
  env: Env,
  driveId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const [backends, otterware, drive] = yield* Effect.all(
    [
      attempt(() =>
        env.DB.prepare(
          `SELECT ${BACKEND_COLUMNS} FROM storage_backend b WHERE b.drive_id = ? ORDER BY b.created_at`,
        )
          .bind(driveId)
          .all<BackendListRow>(),
      ),
      attempt(() =>
        env.DB.prepare(
          `WITH RECURSIVE tree(id) AS (
         SELECT id FROM folder WHERE id = ?
         UNION ALL SELECT f.id FROM folder f JOIN tree t ON f.parent_id = t.id
       ) SELECT count(*) AS file_count, coalesce(sum(af.size), 0) AS byte_size
         FROM artifact_file af
         JOIN artifact_version av ON av.id = af.version_id
         JOIN artifact a ON a.id = av.artifact_id
        WHERE a.folder_id IN (SELECT id FROM tree) AND af.storage_backend_id IS NULL`,
        )
          .bind(driveId)
          .first<{ file_count: number; byte_size: number }>(),
      ),
      attempt(() =>
        env.DB.prepare("SELECT storage_backend_id FROM folder WHERE id = ?")
          .bind(driveId)
          .first<{ storage_backend_id: string | null }>(),
      ),
    ],
    { concurrency: "unbounded" },
  );
  const available = yield* Effect.forEach(backends.results, (row) =>
    evaluate(() => mapBackend(row)).pipe(Effect.catch(() => Effect.succeed(null))),
  );
  return json(
    yield* evaluate(() =>
      readDriveStorageResponse({
        data: {
          defaultBackendId: drive?.storage_backend_id ?? null,
          otterware: {
            fileCount: otterware?.file_count ?? 0,
            byteSize: otterware?.byte_size ?? 0,
          },
          backends: available.filter((backend) => backend !== null),
        },
      }),
    ),
  );
});

const connectStorage = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const input = yield* readCreateStorageBackendInput(request);
  yield* evaluate(() => assertEndpoint(env, "endpoint" in input ? input.endpoint : undefined));
  const { location, credentials } = locationAndCredentials(input);
  yield* probeStorage(driverFor(location, credentials));
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const statements = [
    env.DB.prepare(
      `INSERT INTO storage_backend
        (id, drive_id, name, provider, location_json, credentials_ciphertext, created_by_user_id, created_at, verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      driveId,
      input.name,
      location.provider,
      JSON.stringify(location),
      yield* sealCredentials(env, id, credentials),
      actor.userId,
      now,
      now,
    ),
  ];
  if (input.makeDefault)
    statements.push(
      env.DB.prepare("UPDATE folder SET storage_backend_id = ? WHERE id = ?").bind(id, driveId),
    );
  yield* attempt(() => env.DB.batch(statements));
  yield* audit(env, actor, driveId, "storage.connected", id, {
    name: input.name,
    provider: location.provider,
    default: Boolean(input.makeDefault),
  });
  return json(
    yield* readStorageBackendResponse({
      data: yield* backendRow(env, driveId, id).pipe(
        Effect.flatMap((row) => evaluate(() => mapBackend(row))),
      ),
    }),
    { status: 201 },
  );
});

const setDefaultStorage = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const input = yield* readUpdateDriveStorageInput(request);
  if (input.defaultBackendId) yield* backendRow(env, driveId, input.defaultBackendId);
  yield* attempt(() =>
    env.DB.prepare("UPDATE folder SET storage_backend_id = ? WHERE id = ?")
      .bind(input.defaultBackendId, driveId)
      .run(),
  );
  yield* audit(
    env,
    actor,
    driveId,
    "storage.default_changed",
    input.defaultBackendId ?? "otterware",
    {},
  );
  return yield* listStorage(env, driveId);
});

const verifyStorage = Effect.fnUntraced(function* (
  env: Env,
  driveId: string,
  backendId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  yield* backendRow(env, driveId, backendId);
  yield* probeStorage(yield* storageFor(env, backendId));
  yield* attempt(() =>
    env.DB.prepare("UPDATE storage_backend SET verified_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), backendId)
      .run(),
  );
  return json(
    yield* readStorageBackendResponse({
      data: yield* backendRow(env, driveId, backendId).pipe(
        Effect.flatMap((row) => evaluate(() => mapBackend(row))),
      ),
    }),
  );
});

/** Renames a bucket, or replaces its credentials (checked before they're kept). */
const updateStorage = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
  backendId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const row = yield* backendRow(env, driveId, backendId);
  const input = yield* readRotateCredentials(request);
  const location = yield* evaluate(() => readStorageLocation(JSON.parse(row.location_json)));
  const current = yield* openCredentials(env, row.id, row.credentials_ciphertext);
  let next: Record<string, string> | null = null;
  if (location.provider === "azure") {
    if (input.accountKey && input.sasToken)
      return yield* Effect.fail(
        new HttpError(400, "invalid_credentials", "Give either an account key or a SAS token."),
      );
    if (input.accountKey) next = { accountKey: input.accountKey };
    else if (input.sasToken) next = { sasToken: input.sasToken };
  } else if (input.accessKeyId || input.secretAccessKey) {
    next = {
      accessKeyId: input.accessKeyId ?? current.accessKeyId!,
      secretAccessKey: input.secretAccessKey ?? current.secretAccessKey!,
    };
  }
  const now = new Date().toISOString();
  if (next) {
    yield* probeStorage(driverFor(location, next));
    const sealed = yield* sealCredentials(env, row.id, next);
    yield* attempt(() =>
      env.DB.prepare(
        "UPDATE storage_backend SET credentials_ciphertext = ?, verified_at = ? WHERE id = ?",
      )
        .bind(sealed, now, row.id)
        .run(),
    );
    yield* audit(env, actor, driveId, "storage.credentials_rotated", row.id, {});
  }
  if (input.name)
    yield* attempt(() =>
      env.DB.prepare("UPDATE storage_backend SET name = ? WHERE id = ?")
        .bind(input.name, row.id)
        .run(),
    );
  return json(
    yield* readStorageBackendResponse({
      data: yield* backendRow(env, driveId, backendId).pipe(
        Effect.flatMap((row) => evaluate(() => mapBackend(row))),
      ),
    }),
  );
});

/** Disconnects a bucket that holds nothing (Drive never deletes its contents). */
const disconnectStorage = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
  backendId: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const row = yield* backendRow(env, driveId, backendId);
  if (row.is_default)
    return yield* Effect.fail(
      new HttpError(
        409,
        "storage_is_default",
        "New uploads go to this storage. Choose another for new uploads first.",
      ),
    );
  const held = yield* attempt(() =>
    env.DB.prepare(
      `SELECT
       (SELECT count(*) FROM artifact_file WHERE storage_backend_id = ?) +
       (SELECT count(*) FROM artifact_version WHERE preview_storage_backend_id = ?) +
       (SELECT count(*) FROM artifact_upload WHERE state = 'pending'
          AND instr(manifest_json, ?) > 0) AS total`,
    )
      .bind(backendId, backendId, `"storageBackendId":"${backendId}"`)
      .first<{ total: number }>(),
  );
  if (held?.total)
    return yield* Effect.fail(
      new HttpError(
        409,
        "storage_in_use",
        "Documents are still stored here, including old versions and documents moved to other drives. Delete them before disconnecting it.",
      ),
    );
  yield* attempt(() =>
    env.DB.prepare("DELETE FROM storage_backend WHERE id = ?").bind(backendId).run(),
  );
  yield* audit(env, actor, driveId, "storage.disconnected", backendId, {
    name: row.name,
  });
  return new Response(null, { status: 204 });
});

export const driveStorage = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  driveId: string,
  rest: string[],
): Effect.fn.Return<Response, Error | HttpError> {
  yield* assertDriveOwner(env, actor, driveId);
  const [backendId, action] = rest;
  if (!backendId) {
    if (request.method === "GET") return yield* listStorage(env, driveId);
    if (request.method === "POST") return yield* connectStorage(request, env, actor, driveId);
    if (request.method === "PATCH") return yield* setDefaultStorage(request, env, actor, driveId);
  } else if (!action) {
    if (request.method === "PATCH")
      return yield* updateStorage(request, env, actor, driveId, backendId);
    if (request.method === "DELETE")
      return yield* disconnectStorage(env, actor, driveId, backendId);
  } else if (action === "verify" && request.method === "POST") {
    return yield* verifyStorage(env, driveId, backendId);
  }
  return yield* Effect.fail(new HttpError(404, "not_found", "API endpoint not found."));
});
