import * as S from "effect/Schema";
import * as Cause from "effect/Cause";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  artifactFilesResponseSchema,
  artifactPreviewResponseSchema,
  artifactBootstrapResponseSchema,
  artifactVersionsResponseSchema,
} from "@otter/contracts/drive";
import { Zip, ZipPassThrough } from "fflate";
import { requestedRange, unsatisfiable } from "../content";
import { HttpError, json } from "../http";
import { storageFor, storageResolver } from "../storage";
import { generateThumbnail } from "../thumbnails";
import { type AuthenticatedActor, type Env } from "../types";
import {
  type ArtifactRow,
  type VersionRow,
  type FileRow,
  mapVersion,
  mapFile,
  mapArtifactRecord,
  previewLink,
  isShared,
  folderSlug,
  artifactRow,
  editableArtifact,
} from "./records";

const readArtifactFilesResponse = S.decodeUnknownSync(artifactFilesResponseSchema, {
  errors: "all",
});
const readArtifactVersionsResponse = S.decodeUnknownSync(artifactVersionsResponseSchema, {
  errors: "all",
});
const readArtifactBootstrapResponse = S.decodeUnknownEffect(artifactBootstrapResponseSchema, {
  errors: "all",
});
const readArtifactPreviewResponse = S.decodeUnknownEffect(artifactPreviewResponseSchema, {
  errors: "all",
});

export const listVersions = Effect.fnUntraced(function* (
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const row = yield* artifactRow(env, actor, reference);
  const result = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_version WHERE artifact_id = ? ORDER BY number DESC")
      .bind(row.id)
      .all<VersionRow>(),
  );
  return json(
    yield* evaluate(() =>
      readArtifactVersionsResponse({
        data: result.results.map(mapVersion),
        pagination: { nextCursor: null },
      }),
    ),
  );
});

const selectedVersion = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  artifact: ArtifactRow,
): Effect.fn.Return<VersionRow, Error | HttpError> {
  const requested = new URL(request.url).searchParams.get("version");
  const row = requested
    ? yield* attempt(() =>
        env.DB.prepare("SELECT * FROM artifact_version WHERE artifact_id = ? AND number = ?")
          .bind(artifact.id, Number(requested))
          .first<VersionRow>(),
      )
    : artifact.current_version_id
      ? yield* attempt(() =>
          env.DB.prepare("SELECT * FROM artifact_version WHERE id = ?")
            .bind(artifact.current_version_id)
            .first<VersionRow>(),
        )
      : null;
  if (!row)
    return yield* Effect.fail(new HttpError(404, "version_not_found", "Version not found."));
  return row;
});

export const listFiles = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
  const version = yield* selectedVersion(request, env, artifact);
  const result = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path")
      .bind(version.id)
      .all<FileRow>(),
  );
  return json(
    yield* evaluate(() => readArtifactFilesResponse({ data: result.results.map(mapFile) })),
  );
});

export const readContent = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
  const version = yield* selectedVersion(request, env, artifact);
  return yield* versionFile(
    env,
    version.id,
    new URL(request.url).searchParams.get("path") ?? version.entry_path,
    request.headers.get("range"),
  );
});

/**
 * One of a version's files, served from the app for it to read. With a
 * `Range`, the part asked for: an app's own player streams a video from here.
 */
export const versionFile = Effect.fnUntraced(function* (
  env: Env,
  versionId: string,
  path: string,
  rangeHeader: string | null = null,
): Effect.fn.Return<Response, Error | HttpError> {
  const file = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_file WHERE version_id = ? AND path = ?")
      .bind(versionId, path)
      .first<FileRow>(),
  );
  if (!file) return yield* Effect.fail(new HttpError(404, "file_not_found", "File not found."));
  const range = requestedRange(rangeHeader, file.size);
  if (range === "unsatisfiable") return unsatisfiable(file.size);
  const object = yield* (yield* storageFor(env, file.storage_backend_id)).get(
    file.r2_key,
    range ?? undefined,
  );
  if (!object)
    return yield* Effect.fail(new HttpError(404, "file_not_found", "File body not found."));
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
});

export const downloadArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
  const version = yield* selectedVersion(request, env, artifact);
  return yield* versionArchive(env, artifact.slug, version);
});

/** A version's files, zipped as they stream in. */
export const versionArchive = Effect.fnUntraced(function* (
  env: Env,
  slug: string,
  version: { id: string; number: number },
): Effect.fn.Return<Response, Error | HttpError> {
  const files = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_file WHERE version_id = ? ORDER BY path")
      .bind(version.id)
      .all<FileRow>(),
  );
  const storage = yield* storageResolver(env);
  let archive: Zip;
  let index = 0;
  let active:
    | { reader: ReadableStreamDefaultReader<Uint8Array>; member: ZipPassThrough }
    | undefined;
  let cancelled = false;
  let cancelReason: unknown;

  const cancel = Effect.fnUntraced(function* (reason: unknown) {
    cancelled = true;
    cancelReason = reason;
    archive.terminate();
    if (active) {
      const { reader } = active;
      active = undefined;
      yield* attempt(() => reader.cancel(reason)).pipe(
        Effect.ensuring(Effect.sync(() => reader.releaseLock())),
      );
    }
  });

  const pull = Effect.gen(function* () {
    if (!active) {
      const file = files.results[index++];
      if (!file) return yield* evaluate(() => archive.end());
      const driver = yield* storage(file.storage_backend_id);
      if (cancelled) return;
      const object = yield* driver.get(file.r2_key);
      if (cancelled) return yield* attempt(async () => object?.body.cancel(cancelReason));
      if (!object)
        return yield* new HttpError(
          404,
          "file_not_found",
          `Document file body not found: ${file.path}`,
        );
      active = { reader: object.body.getReader(), member: new ZipPassThrough(file.path) };
      archive.add(active.member);
    }
    const { reader, member } = active;
    while (true) {
      const chunk = yield* attempt(() => reader.read());
      if (cancelled) return;
      if (chunk.done) {
        reader.releaseLock();
        active = undefined;
        return yield* evaluate(() => member.push(new Uint8Array(), true));
      }
      if (chunk.value.length) return yield* evaluate(() => member.push(chunk.value));
    }
  }).pipe(
    Effect.catchCause((cause) =>
      cancelled
        ? Effect.void
        : Effect.ignore(cancel(Cause.squash(cause))).pipe(Effect.andThen(Effect.failCause(cause))),
    ),
  );

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        archive = new Zip((error, chunk, final) => {
          if (error) throw error;
          if (chunk.length) controller.enqueue(chunk);
          if (final) controller.close();
        });
      },
      pull: () => Effect.runPromise(pull),
      cancel: (reason) => Effect.runPromise(cancel(reason)),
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
});

export const previewArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
  const version = yield* selectedVersion(request, env, artifact);
  const entryFile = yield* attempt(() =>
    env.DB.prepare("SELECT content_type FROM artifact_file WHERE version_id = ? AND path = ?")
      .bind(version.id, version.entry_path)
      .first<{ content_type: string }>(),
  );
  if (!entryFile) {
    return yield* Effect.fail(
      new HttpError(404, "file_not_found", "Document entry file not found."),
    );
  }
  return json(
    yield* readArtifactPreviewResponse({
      data: {
        ...(yield* previewLink(env, actor, artifact.id, version)),
        version: mapVersion(version),
        contentType: entryFile.content_type,
        resourceBaseUrl: new URL(
          `/raw/a/${artifact.id}/${version.id}/`,
          env.CONTENT_URL,
        ).toString(),
      },
    }),
  );
});

export const bootstrapArtifact = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* artifactRow(env, actor, reference);
  const versionRows = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM artifact_version WHERE artifact_id = ? ORDER BY number DESC")
      .bind(artifact.id)
      .all<VersionRow>(),
  );
  const requestedVersion = new URL(request.url).searchParams.get("version");
  const selected = requestedVersion
    ? versionRows.results.find((version) => version.number === Number(requestedVersion))
    : versionRows.results.find((version) => version.id === artifact.current_version_id);
  if (!selected)
    return yield* Effect.fail(new HttpError(404, "version_not_found", "Version not found."));
  const entryFile = yield* attempt(() =>
    env.DB.prepare("SELECT content_type FROM artifact_file WHERE version_id = ? AND path = ?")
      .bind(selected.id, selected.entry_path)
      .first<{ content_type: string }>(),
  );
  if (!entryFile)
    return yield* Effect.fail(
      new HttpError(404, "file_not_found", "Document entry file not found."),
    );
  const versions = versionRows.results.map(mapVersion);
  const currentVersion =
    versions.find((version) => version.id === artifact.current_version_id) ?? null;
  return json(
    yield* readArtifactBootstrapResponse({
      data: {
        artifact: mapArtifactRecord(
          env,
          artifact,
          currentVersion,
          yield* folderSlug(env, artifact.folder_id),
          { role: artifact.role, shared: yield* isShared(env, artifact.id) },
        ),
        versions,
        preview: {
          ...(yield* previewLink(env, actor, artifact.id, selected)),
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
});

export const regenerateThumbnail = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | HttpError> {
  const artifact = yield* editableArtifact(env, actor, reference);
  const version = yield* selectedVersion(request, env, artifact);
  const r2Key = yield* generateThumbnail(env, artifact.id, version.id, version.entry_path);
  return json({ data: { version: version.number, r2Key } });
});
