import {
  artifactFilesResponseSchema,
  artifactPreviewResponseSchema,
  artifactBootstrapResponseSchema,
  artifactVersionsResponseSchema,
} from "@otter/contracts/drive";
import { Zip, ZipPassThrough } from "fflate";
import { assertCanWrite } from "../actor";
import { requestedRange } from "../content";
import { HttpError, json } from "../http";
import { storageFor, storageResolver } from "../storage";
import { generateThumbnail } from "../thumbnails";
import { type AuthenticatedActor, type Env } from "../types";
import {
  type ArtifactRow,
  type VersionRow,
  type FileRow,
  onDocument,
  mapVersion,
  mapFile,
  mapArtifactRecord,
  previewLink,
  isShared,
  folderSlug,
  artifactRow,
} from "./records";

export async function listVersions(
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const row = await artifactRow(env, actor, reference);
  const result = await env.DB.prepare(
    "SELECT * FROM artifact_version WHERE artifact_id = ? ORDER BY number DESC",
  )
    .bind(row.id)
    .all<VersionRow>();
  return json(
    artifactVersionsResponseSchema.parse({
      data: result.results.map(mapVersion),
      pagination: { nextCursor: null },
    }),
  );
}

async function selectedVersion(
  request: Request,
  env: Env,
  artifact: ArtifactRow,
): Promise<VersionRow> {
  const requested = new URL(request.url).searchParams.get("version");
  const row = requested
    ? await env.DB.prepare("SELECT * FROM artifact_version WHERE artifact_id = ? AND number = ?")
        .bind(artifact.id, Number(requested))
        .first<VersionRow>()
    : artifact.current_version_id
      ? await env.DB.prepare("SELECT * FROM artifact_version WHERE id = ?")
          .bind(artifact.current_version_id)
          .first<VersionRow>()
      : null;
  if (!row) throw new HttpError(404, "version_not_found", "Version not found.");
  return row;
}

export async function listFiles(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference);
  const version = await selectedVersion(request, env, artifact);
  const result = await env.DB.prepare(
    "SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path",
  )
    .bind(version.id)
    .all<FileRow>();
  return json(artifactFilesResponseSchema.parse({ data: result.results.map(mapFile) }));
}

export async function readContent(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference);
  const version = await selectedVersion(request, env, artifact);
  return versionFile(
    env,
    version.id,
    new URL(request.url).searchParams.get("path") ?? version.entry_path,
    request.headers.get("range"),
  );
}

/**
 * One of a version's files, served from the app for it to read. With a
 * `Range`, the part asked for: an app's own player streams a video from here.
 */
export async function versionFile(
  env: Env,
  versionId: string,
  path: string,
  rangeHeader: string | null = null,
): Promise<Response> {
  const file = await env.DB.prepare("SELECT * FROM artifact_file WHERE version_id = ? AND path = ?")
    .bind(versionId, path)
    .first<FileRow>();
  if (!file) throw new HttpError(404, "file_not_found", "File not found.");
  const range = requestedRange(rangeHeader, file.size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: {
        "content-range": `bytes */${file.size}`,
        "accept-ranges": "bytes",
      },
    });
  }
  const object = await (
    await storageFor(env, file.storage_backend_id)
  ).get(file.r2_key, range ?? undefined);
  if (!object) throw new HttpError(404, "file_not_found", "File body not found.");
  const headers = new Headers();
  headers.set("content-type", file.content_type);
  headers.set("content-length", String(range ? range.length : file.size));
  headers.set("accept-ranges", "bytes");
  if (object.etag) headers.set("etag", object.etag);
  headers.set("cache-control", "private, max-age=31536000, immutable");
  headers.set("x-content-type-options", "nosniff");
  // The app reads these bytes; opened directly, they must never render on
  // its origin (uploaded content runs only on the content origin).
  headers.set("content-security-policy", "default-src 'none'; sandbox");
  headers.set("content-disposition", "attachment");
  if (!range) return new Response(object.body, { headers });
  headers.set(
    "content-range",
    `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`,
  );
  return new Response(object.body, { status: 206, headers });
}

export async function downloadArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference);
  const version = await selectedVersion(request, env, artifact);
  return versionArchive(env, artifact.slug, version);
}

/** A version's files, zipped as they stream in. */
export async function versionArchive(
  env: Env,
  slug: string,
  version: { id: string; number: number },
): Promise<Response> {
  const files = await env.DB.prepare(
    "SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path",
  )
    .bind(version.id)
    .all<FileRow>();
  const storage = storageResolver(env);
  let archive: Zip;
  let index = 0;
  let active:
    | { reader: ReadableStreamDefaultReader<Uint8Array>; member: ZipPassThrough }
    | undefined;
  let cancelled = false;
  let cancelReason: unknown;

  async function cancel(reason: unknown) {
    cancelled = true;
    cancelReason = reason;
    archive.terminate();
    if (active) {
      const { reader } = active;
      active = undefined;
      try {
        await reader.cancel(reason);
      } finally {
        reader.releaseLock();
      }
    }
  }

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        archive = new Zip((error, chunk, final) => {
          if (error) throw error;
          if (chunk.length) controller.enqueue(chunk);
          if (final) controller.close();
        });
      },
      async pull() {
        try {
          if (!active) {
            const file = files.results[index++];
            if (!file) return archive.end();
            const driver = await storage(file.storage_backend_id);
            if (cancelled) return;
            const object = await driver.get(file.r2_key);
            if (cancelled) return object?.body.cancel(cancelReason);
            if (!object) {
              throw new HttpError(
                404,
                "file_not_found",
                `Document file body not found: ${file.path}`,
              );
            }
            active = { reader: object.body.getReader(), member: new ZipPassThrough(file.path) };
            archive.add(active.member);
          }
          const { reader, member } = active;
          while (true) {
            const chunk = await reader.read();
            if (cancelled) return;
            if (chunk.done) {
              reader.releaseLock();
              active = undefined;
              return member.push(new Uint8Array(), true);
            }
            if (chunk.value.length) return member.push(chunk.value);
          }
        } catch (error) {
          if (cancelled) return;
          await cancel(error).catch(() => {});
          throw error;
        }
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${slug}-v${version.number}.zip"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function previewArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference);
  const version = await selectedVersion(request, env, artifact);
  const entryFile = await env.DB.prepare(
    "SELECT content_type FROM artifact_file WHERE version_id = ? AND path = ?",
  )
    .bind(version.id, version.entry_path)
    .first<{ content_type: string }>();
  if (!entryFile) {
    throw new HttpError(404, "file_not_found", "Document entry file not found.");
  }
  return json(
    artifactPreviewResponseSchema.parse({
      data: {
        ...(await previewLink(env, actor, artifact.id, version)),
        version: mapVersion(version),
        contentType: entryFile.content_type,
        resourceBaseUrl: new URL(
          `/raw/a/${artifact.id}/${version.id}/`,
          env.CONTENT_URL,
        ).toString(),
      },
    }),
  );
}

export async function bootstrapArtifact(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference);
  const versionRows = await env.DB.prepare(
    "SELECT * FROM artifact_version WHERE artifact_id = ? ORDER BY number DESC",
  )
    .bind(artifact.id)
    .all<VersionRow>();
  const requestedVersion = new URL(request.url).searchParams.get("version");
  const selected = requestedVersion
    ? versionRows.results.find((version) => version.number === Number(requestedVersion))
    : versionRows.results.find((version) => version.id === artifact.current_version_id);
  if (!selected) throw new HttpError(404, "version_not_found", "Version not found.");
  const entryFile = await env.DB.prepare(
    "SELECT content_type FROM artifact_file WHERE version_id = ? AND path = ?",
  )
    .bind(selected.id, selected.entry_path)
    .first<{ content_type: string }>();
  if (!entryFile) throw new HttpError(404, "file_not_found", "Document entry file not found.");
  const versions = versionRows.results.map(mapVersion);
  const currentVersion =
    versions.find((version) => version.id === artifact.current_version_id) ?? null;
  return json(
    artifactBootstrapResponseSchema.parse({
      data: {
        artifact: mapArtifactRecord(
          env,
          artifact,
          currentVersion,
          await folderSlug(env, artifact.folder_id),
          { role: artifact.role, shared: await isShared(env, artifact.id) },
        ),
        versions,
        preview: {
          ...(await previewLink(env, actor, artifact.id, selected)),
          version: mapVersion(selected),
          contentType: entryFile.content_type,
          resourceBaseUrl: new URL(
            `/raw/a/${artifact.id}/${selected.id}/`,
            env.CONTENT_URL,
          ).toString(),
        },
      },
    }),
  );
}

export async function regenerateThumbnail(
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Promise<Response> {
  const artifact = await artifactRow(env, actor, reference, {
    requireModify: true,
  });
  assertCanWrite(onDocument(actor, artifact), "update");
  const version = await selectedVersion(request, env, artifact);
  const r2Key = await generateThumbnail(env, artifact.id, version.id, version.entry_path);
  return json({ data: { version: version.number, r2Key } });
}
