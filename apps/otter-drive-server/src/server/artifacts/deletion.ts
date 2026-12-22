import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { waitUntil } from "cloudflare:workers";
import { decodeRows } from "../database";
import { assertCanPermanentlyDelete } from "../actor";
import { HttpError } from "../http";
import { storageResolver } from "../storage";
import { deleteAll } from "../storage/driver";
import { type AuthenticatedActor, type Env } from "../types";
import { onDocument, artifactRow } from "./records";
import { CleanupRow } from "./uploads";

const readCleanup = S.decodeUnknownEffect(S.Array(CleanupRow));
const FileKeyRow = S.Struct({ r2_key: S.String, storage_backend_id: S.NullOr(S.String) });
const PreviewKeyRow = S.Struct({
  preview_r2_key: S.String,
  preview_storage_backend_id: S.NullOr(S.String),
});

/** An object to delete, and the storage it's in. */
interface StoredKey {
  key: string;
  backendId: string | null;
}

const deleteArtifactStorage = Effect.fnUntraced(function* (
  env: Env,
  objects: StoredKey[],
  uploads: readonly object[],
): Effect.fn.Return<void, Error | SqlError | HttpError, D1Client> {
  const storage = yield* storageResolver(env);
  const rows = yield* readCleanup(uploads).pipe(
    Effect.mapError(() => new Error("Invalid upload cleanup manifest")),
  );
  const files = rows.flatMap((row) => row.manifest_json);
  yield* Effect.forEach(
    files,
    (file) =>
      file.multipartUploadId
        ? Effect.ignore(
            Effect.gen(function* () {
              return yield* (yield* storage(file.storageBackendId)).abortMultipart(
                file.r2Key,
                file.multipartUploadId!,
              );
            }),
          )
        : Effect.void,
    { concurrency: 4, discard: true },
  );
  const byBackend = new Map<string | null, Set<string>>();
  function add(backend: string | null, key: string) {
    let keys = byBackend.get(backend);
    if (!keys) {
      keys = new Set();
      byBackend.set(backend, keys);
    }
    keys.add(key);
  }
  for (const object of objects) add(object.backendId, object.key);
  for (const file of files) add(file.storageBackendId ?? null, file.r2Key);
  yield* deleteAll(
    byBackend,
    Effect.fnUntraced(function* ([backendId, keys]) {
      return yield* (yield* storage(backendId)).delete([...keys]);
    }),
  );
});

export const permanentlyDeleteArtifact = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* artifactRow(actor, reference, { requireModify: true });
  yield* evaluate(() => assertCanPermanentlyDelete(onDocument(actor, row)));
  if (!row.archived_at) {
    return yield* Effect.fail(
      new HttpError(
        409,
        "artifact_not_archived",
        "Archive the document before permanently deleting it.",
      ),
    );
  }

  const [files, previews, uploads] = yield* Effect.all(
    [
      sql`SELECT af.r2_key, af.storage_backend_id
         FROM artifact_file af
         JOIN artifact_version av ON av.id = af.version_id
        WHERE av.artifact_id = ${row.id}`.pipe(decodeRows(FileKeyRow)),
      sql`SELECT preview_r2_key, preview_storage_backend_id FROM artifact_version
        WHERE artifact_id = ${row.id} AND preview_r2_key IS NOT NULL`.pipe(
        decodeRows(PreviewKeyRow),
      ),
      sql`SELECT * FROM artifact_upload WHERE artifact_id = ${row.id}`,
    ],
    { concurrency: "unbounded" },
  );
  const objectKeys: StoredKey[] = [
    ...files.map((file) => ({
      key: file.r2_key,
      backendId: file.storage_backend_id,
    })),
    ...previews.map((preview) => ({
      key: preview.preview_r2_key,
      backendId: preview.preview_storage_backend_id,
    })),
  ];
  const now = new Date().toISOString();
  yield* sql.batch([
    sql`INSERT INTO audit_event
        (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
       VALUES (${crypto.randomUUID()}, ${row.folder_id}, ${actor.type}, ${actor.id}, ${actor.name}, 'artifact.permanently_deleted', 'artifact', ${row.id}, ${JSON.stringify({ title: row.title, slug: row.slug })}, ${now})`,
    sql`DELETE FROM artifact WHERE id = ${row.id}`,
  ]);
  waitUntil(
    Effect.runPromiseWith(yield* Effect.context<D1Client>())(
      deleteArtifactStorage(env, objectKeys, uploads).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            console.error("Document storage cleanup failed", row.id, error);
          }),
        ),
      ),
    ),
  );
  return new Response(null, { status: 204 });
});

export const deleteDraft = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* artifactRow(actor, reference, {
    requireModify: true,
    includeDraft: true,
  });
  const published = () =>
    new HttpError(409, "not_a_draft", "Published documents cannot be deleted.");
  if (row.state !== "draft") return yield* Effect.fail(published());
  // Completion may commit after the access check. Only clean up if the conditional delete won.
  const [uploads, removed] = yield* sql.batch([
    sql`SELECT * FROM artifact_upload WHERE artifact_id = ${row.id}`,
    sql`DELETE FROM artifact WHERE id = ${row.id} AND state = 'draft' RETURNING id`,
  ]);
  if (!removed.length) return yield* Effect.fail(published());
  if (uploads.length)
    waitUntil(
      Effect.runPromiseWith(yield* Effect.context<D1Client>())(
        deleteArtifactStorage(env, [], uploads).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              console.error("Draft storage cleanup failed", row.id, error);
            }),
          ),
        ),
      ),
    );
  return new Response(null, { status: 204 });
});
