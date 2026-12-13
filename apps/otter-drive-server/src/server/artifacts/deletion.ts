import * as Effect from "effect/Effect";
import { waitUntil } from "cloudflare:workers";
import { assertCanPermanentlyDelete } from "../actor";
import { HttpError } from "../http";
import { storageResolver } from "../storage";
import { deleteAll } from "../storage/driver";
import { type AuthenticatedActor, type Env } from "../types";
import { attempt } from "@otter/shared/effects";
import { onDocument, artifactRow } from "./records";
import { type UploadRow, uploadManifest } from "./uploads";

/** An object to delete, and the storage it's in. */
interface StoredKey {
  key: string;
  backendId: string | null;
}

async function deleteArtifactStorage(
  env: Env,
  objects: StoredKey[],
  uploads: UploadRow[],
): Promise<void> {
  const storage = storageResolver(env);
  const files = uploads.flatMap(uploadManifest);
  await Effect.runPromise(
    Effect.forEach(
      files,
      (file) =>
        file.multipartUploadId
          ? Effect.ignore(
              attempt(async () =>
                (await storage(file.storageBackendId)).abortMultipart(
                  file.r2Key,
                  file.multipartUploadId!,
                ),
              ),
            )
          : Effect.void,
      { concurrency: 4, discard: true },
    ),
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
  await deleteAll(byBackend, async ([backendId, keys]) =>
    (await storage(backendId)).delete([...keys]),
  );
}

export async function permanentlyDeleteArtifact(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference, { requireModify: true });
  assertCanPermanentlyDelete(onDocument(actor, row));
  if (!row.archived_at) {
    throw new HttpError(
      409,
      "artifact_not_archived",
      "Archive the document before permanently deleting it.",
    );
  }

  const [files, previews, uploads] = await Promise.all([
    env.DB.prepare(
      `SELECT af.r2_key, af.storage_backend_id
         FROM artifact_file af
         JOIN artifact_version av ON av.id = af.version_id
        WHERE av.artifact_id = ?`,
    )
      .bind(row.id)
      .all<{ r2_key: string; storage_backend_id: string | null }>(),
    env.DB.prepare(
      `SELECT preview_r2_key, preview_storage_backend_id FROM artifact_version
        WHERE artifact_id = ? AND preview_r2_key IS NOT NULL`,
    )
      .bind(row.id)
      .all<{
        preview_r2_key: string;
        preview_storage_backend_id: string | null;
      }>(),
    env.DB.prepare("SELECT * FROM artifact_upload WHERE artifact_id = ?")
      .bind(row.id)
      .all<UploadRow>(),
  ]);
  const objectKeys: StoredKey[] = [
    ...files.results.map((file) => ({
      key: file.r2_key,
      backendId: file.storage_backend_id,
    })),
    ...previews.results.map((preview) => ({
      key: preview.preview_r2_key,
      backendId: preview.preview_storage_backend_id,
    })),
  ];
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO audit_event
        (id, folder_id, actor_type, actor_id, actor_name, action, resource_type, resource_id, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, 'artifact.permanently_deleted', 'artifact', ?, ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      row.folder_id,
      actor.type,
      actor.id,
      actor.name,
      row.id,
      JSON.stringify({ title: row.title, slug: row.slug }),
      now,
    ),
    env.DB.prepare("DELETE FROM artifact WHERE id = ?").bind(row.id),
  ]);
  waitUntil(
    deleteArtifactStorage(env, objectKeys, uploads.results).catch((error: unknown) => {
      console.error("Document storage cleanup failed", row.id, error);
    }),
  );
  return new Response(null, { status: 204 });
}

export async function deleteDraft(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference, {
    requireModify: true,
    includeDraft: true,
  });
  const published = () =>
    new HttpError(409, "not_a_draft", "Published documents cannot be deleted.");
  if (row.state !== "draft") throw published();
  // Completion may commit after the access check. Only clean up if the conditional delete won.
  const [uploads, removed] = await env.DB.batch<UploadRow>([
    env.DB.prepare("SELECT * FROM artifact_upload WHERE artifact_id = ?").bind(row.id),
    env.DB.prepare("DELETE FROM artifact WHERE id = ? AND state = 'draft'").bind(row.id),
  ]);
  if (!removed?.meta.changes) throw published();
  if (uploads?.results.length)
    waitUntil(
      deleteArtifactStorage(env, [], uploads.results).catch((error: unknown) => {
        console.error("Draft storage cleanup failed", row.id, error);
      }),
    );
  return new Response(null, { status: 204 });
}
