import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { artifactResponseSchema, type Artifact } from "@otter/contracts/drive";
import { publishDraft } from "@otter/shared/drive-upload";
import { attempt } from "@otter/shared/effects";
import { api, type SlugTaken } from "#/lib/api";
import { prepareBlob, publishBlobs } from "./publish-document-version";

const readArtifactResponse = S.decodeUnknownEffect(artifactResponseSchema);

export interface PickedFile {
  file: File;
  path: string;
}

const mimeByExtension: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  woff: "font/woff",
  woff2: "font/woff2",
};

function contentTypeFor(file: File, path: string): string {
  if (file.type) return file.type;
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return mimeByExtension[extension] ?? "application/octet-stream";
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function pickEntryPath(files: PickedFile[]): string {
  if (files.length === 1) return files[0]!.path;
  const paths = files.map((file) => file.path);
  return (
    paths.find((path) => path === "index.html") ??
    paths.find((path) => path.endsWith("/index.html")) ??
    paths.find((path) => /\.html?$/.test(path)) ??
    paths[0]!
  );
}

export function relativePaths(list: FileList): PickedFile[] {
  const files = Array.from(list).map((file) => ({
    file,
    path: file.webkitRelativePath || file.name,
  }));
  // A folder pick prefixes every path with the folder name; strip it so the
  // entry path is `index.html`, not `dist/index.html`.
  const root = files[0]?.path.split("/")[0];
  const folderPick =
    files.length > 0 &&
    files.every((file) => file.path.includes("/") && file.path.startsWith(`${root}/`));
  return folderPick
    ? files.map((file) => ({
        ...file,
        path: file.path.slice(root!.length + 1),
      }))
    : files;
}

/** Splits a title out of a file or folder name: `q3-report.pdf` -> `q3 report`. */
export function titleFromName(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

/**
 * Creates a document and publishes `files` as its first version. When
 * `retryTakenSlug` is set, a taken slug is retried once with a short suffix.
 */
export async function uploadDocument({
  folderId,
  files,
  title,
  slug,
  retryTakenSlug = false,
  onStatus,
}: {
  folderId: string;
  files: PickedFile[];
  title: string;
  slug: string;
  retryTakenSlug?: boolean;
  onStatus?: (status: string) => void;
}): Promise<Artifact> {
  const entryPath = pickEntryPath(files);
  const create = (documentSlug: string): Effect.Effect<Artifact, Error | SlugTaken> =>
    attempt((signal) =>
      api("/api/v1/artifacts", {
        method: "POST",
        signal,
        folderId,
        body: JSON.stringify({ slug: documentSlug, title, entryPath, label: "Initial version" }),
      }),
    ).pipe(
      Effect.flatMap(readArtifactResponse),
      Effect.map((result) => result.data),
    );

  onStatus?.("Preparing files…");
  const prepared = await Effect.runPromise(
    Effect.forEach(
      files,
      ({ file, path }) => attempt(() => prepareBlob(file, path, contentTypeFor(file, path))),
      { concurrency: 2 },
    ),
  );
  onStatus?.("Creating document…");
  const result = await Effect.runPromise(
    publishDraft(
      create(slug).pipe(
        Effect.catchTag("SlugTaken", (error) =>
          retryTakenSlug
            ? create(`${slug.slice(0, 75)}-${crypto.randomUUID().slice(0, 4)}`)
            : Effect.fail(error),
        ),
      ),
      ({ id }) =>
        publishBlobs(
          id,
          folderId,
          {
            label: "Initial version",
            entryPath,
            files: prepared,
            expectedCurrentVersion: 0,
          },
          onStatus,
        ),
      ({ id }) =>
        attempt((signal) =>
          api(`/api/v1/artifacts/${encodeURIComponent(id)}/draft`, {
            method: "DELETE",
            folderId,
            signal,
          }),
        ),
    ),
  );
  return result.data.artifact;
}
