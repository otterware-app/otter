import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import * as Effect from "effect/Effect";
import type { ArtifactFile, CreateUploadInput } from "@otter/contracts/drive";
import { publishVersion } from "@otter/shared/drive-upload";
import { attempt } from "@otter/shared/effects";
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
    post: (path, body, signal) => client.post(path, body, signal),
    transfer: (file, index) => {
      progress?.(`Uploading ${index + 1}/${version.files.length}: ${file.path}`);
      return {
        concurrency: 3,
        progress: (part, count) => progress?.(`  part ${part}/${count}`),
        put: async ({ url, start, end, signal }) => {
          const stream =
            start === end
              ? null
              : createReadStream(file.absolutePath, { start, end: end - 1, signal });
          try {
            return await client.request(url, {
              method: "PUT",
              signal,
              headers: {
                "content-length": String(end - start),
                "content-type": file.contentType,
                "x-content-sha256": file.sha256,
              },
              body: stream ?? new Uint8Array(),
              duplex: "half",
            });
          } finally {
            stream?.destroy();
          }
        },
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
      attempt(async (signal) => {
        const target = resolve(root, file.path);
        if (!target.startsWith(`${root}/`) && target !== root) {
          throw new Error(`Unsafe file path returned by server: ${file.path}`);
        }
        const query = new URLSearchParams({ path: file.path });
        if (version) query.set("version", version);
        const response = await client.request<Response>(
          `/api/v1/artifacts/${encodeURIComponent(id)}/content?${query}`,
          { raw: true, signal },
        );
        const bytes = Buffer.from(await response.arrayBuffer());
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes, { signal });
        progress?.(`Downloaded ${file.path}`);
      }),
    { concurrency: 4, discard: true },
  );
}
