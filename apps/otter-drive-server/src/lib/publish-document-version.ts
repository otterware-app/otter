import * as Effect from "effect/Effect";
import type { CreateUploadInput } from "@otter/contracts/drive";
import { publishVersion } from "@otter/shared/drive-upload";
import { attempt } from "@otter/shared/effects";
import { api } from "./api";

export async function prepareBlob(
  blob: Blob,
  path: string,
  contentType = blob.type || "application/octet-stream",
) {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return { blob, path, contentType, size: blob.size, sha256 };
}

export function publishBlobs(
  reference: string,
  folderId: string | undefined,
  version: Omit<CreateUploadInput, "files"> & { files: Awaited<ReturnType<typeof prepareBlob>>[] },
  onStatus?: (status: string) => void,
) {
  return publishVersion(reference, version, {
    post: (path, body) =>
      attempt((signal) =>
        api(path, { method: "POST", folderId, signal, body: JSON.stringify(body) }),
      ),
    transfer: (file, index) => {
      onStatus?.(`Uploading ${index + 1}/${version.files.length}: ${file.path}`);
      return {
        put: ({ url, start, end }) =>
          attempt((signal) =>
            api(url, {
              method: "PUT",
              folderId,
              signal,
              headers: { "content-type": file.contentType, "x-content-sha256": file.sha256 },
              body: file.blob.slice(start, end),
            }),
          ),
      };
    },
    publishing: () => onStatus?.("Publishing…"),
  });
}

/** Publish an edited entry with all unchanged files from its source version. */
export async function publishDocumentVersion(input: {
  blob: Blob;
  entryPath: string;
  baseVersion: number;
  expectedCurrentVersion: number;
  /** The folder you reach the document through; undefined when by id. */
  folderId: string | undefined;
  /** Its slug in that folder, or its id. */
  slug: string;
}): Promise<number> {
  const file = await prepareBlob(input.blob, input.entryPath);
  const result = await Effect.runPromise(
    publishBlobs(input.slug, input.folderId, {
      label: "Edited in Otter Drive",
      entryPath: input.entryPath,
      baseVersion: input.baseVersion,
      expectedCurrentVersion: input.expectedCurrentVersion,
      files: [file],
    }),
  );
  return result.data.version.number;
}
