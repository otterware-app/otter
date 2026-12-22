import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Effect from "effect/Effect";
import type { ArtifactFile, CreateUploadInput } from "@otter/contracts/drive";
import { publishVersion } from "@otter/shared/drive-upload";
import { attempt, evaluate } from "@otter/shared/effects";
import type { ApiClient } from "./client";
import type { LocalArtifactFile } from "./files";

export function publishFiles(
  client: ApiClient,
  id: string,
  version: Omit<CreateUploadInput, "files"> & { files: LocalArtifactFile[] },
  progress?: (message: string) => void,
) {
  return publishVersion(id, version, {
    concurrency: 4,
    post: (path, body, signal) => Effect.runPromise(client.post(path, body), { signal }),
    transfer: (file, index) => {
      progress?.(`Uploading ${index + 1}/${version.files.length}: ${file.path}`);
      return {
        concurrency: 3,
        progress: (part, count) => progress?.(`  part ${part}/${count}`),
        put: ({ url, start, end, signal }) =>
          Effect.runPromise(
            Effect.acquireUseRelease(
              evaluate(() =>
                start === end
                  ? null
                  : createReadStream(file.absolutePath, { start, end: end - 1, signal }),
              ),
              (stream) =>
                client.request(url, {
                  method: "PUT",
                  headers: {
                    "content-length": String(end - start),
                    "content-type": file.contentType,
                    "x-content-sha256": file.sha256,
                  },
                  body: stream ?? new Uint8Array(),
                  duplex: "half",
                }),
              (stream) =>
                Effect.sync(() => {
                  stream?.destroy();
                }),
            ),
            { signal },
          ),
      };
    },
  });
}

export function pullFiles(
  client: ApiClient,
  id: string,
  files: ArtifactFile[],
  root: string,
  version?: string,
  progress?: (message: string) => void,
) {
  return Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const target = resolve(root, file.path);
        if (!target.startsWith(`${root}/`) && target !== root) {
          return yield* Effect.fail(new Error(`Unsafe file path returned by server: ${file.path}`));
        }
        const query = new URLSearchParams({ path: file.path });
        if (version) query.set("version", version);
        const bytes = yield* client.bytes(
          `/api/v1/artifacts/${encodeURIComponent(id)}/content?${query}`,
        );
        yield* attempt(() => mkdir(dirname(target), { recursive: true }));
        yield* attempt((signal) => writeFile(target, Buffer.from(bytes), { signal }));
        progress?.(`Downloaded ${file.path}`);
      }),
    { concurrency: 4, discard: true },
  );
}
