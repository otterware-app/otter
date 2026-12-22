import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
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
import { decodeRows, decodeFirst } from "../database";
import { requestedRange, unsatisfiable } from "../content";
import { HttpError, json } from "../http";
import { storageFor, storageResolver } from "../storage";
import { generateThumbnail } from "../thumbnails";
import { type AuthenticatedActor, type Env } from "../types";
import {
  type ArtifactRow,
  VersionRow,
  FileRow,
  mapVersion,
  mapFile,
  mapArtifactRecord,
  previewLink,
  isShared,
  folderSlug,
  artifactRow,
  editableArtifact,
} from "./records";

const ContentTypeRow = S.Struct({ content_type: S.String });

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
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const row = yield* artifactRow(actor, reference);
  const result =
    yield* sql`SELECT * FROM artifact_version WHERE artifact_id = ${row.id} ORDER BY number DESC`.pipe(
      decodeRows(VersionRow),
    );
  return json(
    yield* evaluate(() =>
      readArtifactVersionsResponse({
        data: result.map(mapVersion),
        pagination: { nextCursor: null },
      }),
    ),
  );
});

const selectedVersion = Effect.fnUntraced(function* (
  request: Request,
  artifact: ArtifactRow,
): Effect.fn.Return<VersionRow, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const requested = new URL(request.url).searchParams.get("version");
  const row = requested
    ? yield* sql`SELECT * FROM artifact_version WHERE artifact_id = ${artifact.id} AND number = ${Number(requested)}`.pipe(
        decodeFirst(VersionRow),
      )
    : artifact.current_version_id
      ? yield* sql`SELECT * FROM artifact_version WHERE id = ${artifact.current_version_id}`.pipe(
          decodeFirst(VersionRow),
        )
      : null;
  if (!row)
    return yield* Effect.fail(new HttpError(404, "version_not_found", "Version not found."));
  return row;
});

export const listFiles = Effect.fnUntraced(function* (
  request: Request,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* artifactRow(actor, reference);
  const version = yield* selectedVersion(request, artifact);
  const result =
    yield* sql`SELECT * FROM artifact_file WHERE version_id = ${version.id} ORDER BY path`.pipe(
      decodeRows(FileRow),
    );
  return json(yield* evaluate(() => readArtifactFilesResponse({ data: result.map(mapFile) })));
});

export const readContent = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  actor: AuthenticatedActor,
  reference: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const artifact = yield* artifactRow(actor, reference);
  const version = yield* selectedVersion(request, artifact);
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
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const file =
    yield* sql`SELECT * FROM artifact_file WHERE version_id = ${versionId} AND path = ${path}`.pipe(
      decodeFirst(FileRow),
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
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const artifact = yield* artifactRow(actor, reference);
  const version = yield* selectedVersion(request, artifact);
  return yield* versionArchive(env, artifact.slug, version);
});

/** A version's files, zipped as they stream in. */
export const versionArchive = Effect.fnUntraced(function* (
  env: Env,
  slug: string,
  version: { id: string; number: number },
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const files =
    yield* sql`SELECT * FROM artifact_file WHERE version_id = ${version.id} ORDER BY path`.pipe(
      decodeRows(FileRow),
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
      const file = files[index++];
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
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* artifactRow(actor, reference);
  const version = yield* selectedVersion(request, artifact);
  const entryFile =
    yield* sql`SELECT content_type FROM artifact_file WHERE version_id = ${version.id} AND path = ${version.entry_path}`.pipe(
      decodeFirst(ContentTypeRow),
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
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  const artifact = yield* artifactRow(actor, reference);
  const versionRows =
    yield* sql`SELECT * FROM artifact_version WHERE artifact_id = ${artifact.id} ORDER BY number DESC`.pipe(
      decodeRows(VersionRow),
    );
  const requestedVersion = new URL(request.url).searchParams.get("version");
  const selected = requestedVersion
    ? versionRows.find((version) => version.number === Number(requestedVersion))
    : versionRows.find((version) => version.id === artifact.current_version_id);
  if (!selected)
    return yield* Effect.fail(new HttpError(404, "version_not_found", "Version not found."));
  const entryFile =
    yield* sql`SELECT content_type FROM artifact_file WHERE version_id = ${selected.id} AND path = ${selected.entry_path}`.pipe(
      decodeFirst(ContentTypeRow),
    );
  if (!entryFile)
    return yield* Effect.fail(
      new HttpError(404, "file_not_found", "Document entry file not found."),
    );
  const versions = versionRows.map(mapVersion);
  const currentVersion =
    versions.find((version) => version.id === artifact.current_version_id) ?? null;
  return json(
    yield* readArtifactBootstrapResponse({
      data: {
        artifact: mapArtifactRecord(
          env,
          artifact,
          currentVersion,
          yield* folderSlug(artifact.folder_id),
          { role: artifact.role, shared: yield* isShared(artifact.id) },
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
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const artifact = yield* editableArtifact(actor, reference);
  const version = yield* selectedVersion(request, artifact);
  const r2Key = yield* generateThumbnail(env, artifact.id, version.id, version.entry_path);
  return json({ data: { version: version.number, r2Key } });
});
