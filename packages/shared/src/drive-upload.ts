import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import {
  API_VERSION,
  completeUploadResponseSchema,
  createUploadInputSchema,
  multipartUploadPartResponseSchema,
  uploadSessionResponseSchema,
  type ArtifactFile,
  type CreateUploadInput,
  type UploadPart,
  type UploadSession,
} from "@otter/contracts/drive";
import { attempt } from "./effects.ts";

type Transfer = {
  put: (range: {
    url: string;
    start: number;
    /** Exclusive, as for Blob.slice and Uint8Array.subarray. */
    end: number;
    signal: AbortSignal;
  }) => Promise<unknown>;
  complete: (url: string, parts: UploadPart[], signal: AbortSignal) => Promise<unknown>;
  progress?: (part: number, count: number) => void;
  concurrency?: number;
};
const readPart = S.decodeUnknownResult(multipartUploadPartResponseSchema);

export const uploadBytes = Effect.fn("Drive.uploadBytes")(function* (
  remote: UploadSession["files"][number],
  size: number,
  transfer: Transfer,
) {
  if (!remote.multipart) {
    yield* attempt((signal) =>
      transfer.put({ url: remote.uploadUrl, start: 0, end: size, signal }),
    );
    return;
  }
  const { partSize } = remote;
  if (!partSize || !Number.isSafeInteger(partSize) || partSize < 1)
    return yield* Effect.fail(new Error("The upload session omitted its part size."));
  const count = Math.ceil(size / partSize);
  if (!count) return yield* Effect.fail(new Error("Cannot upload an empty multipart file."));
  const parts = yield* Effect.forEach(
    Array.from({ length: count }, (_, i) => i + 1),
    (partNumber) =>
      Effect.gen(function* () {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(size, start + partSize);
        const result = yield* attempt((signal) => {
          const url = new URL(remote.uploadUrl);
          url.searchParams.set("part", String(partNumber));
          return transfer.put({ url: url.toString(), start, end, signal });
        });
        const receipt = readPart(result);
        if (receipt._tag === "Failure" || receipt.success.data.partNumber !== partNumber)
          return yield* Effect.fail(new Error("Otter Drive didn't confirm part of the upload."));
        transfer.progress?.(partNumber, count);
        return receipt.success.data;
      }),
    { concurrency: transfer.concurrency ?? 1 },
  );
  yield* attempt((signal) => {
    const url = new URL(remote.uploadUrl);
    url.pathname += "/complete";
    return transfer.complete(url.toString(), parts, signal);
  });
});

const api = `/api/${API_VERSION}`;
const readPublication = S.decodeUnknownEffect(completeUploadResponseSchema);

const readUploadSession = S.decodeUnknownEffect(uploadSessionResponseSchema);

const readManifest = S.decodeUnknownEffect(createUploadInputSchema);

export function publishVersion<File extends ArtifactFile>(
  reference: string,
  version: Omit<CreateUploadInput, "files"> & { files: File[] },
  transport: {
    post: (path: string, body: unknown, signal: AbortSignal) => Promise<unknown>;
    transfer: (file: File, index: number) => Omit<Transfer, "complete">;
    concurrency?: number;
    publishing?: () => void;
  },
) {
  return Effect.gen(function* () {
    const byPath = new Map(version.files.map((file) => [file.path, file]));
    if (!byPath.size || byPath.size !== version.files.length || !byPath.has(version.entryPath))
      return yield* Effect.fail(
        new Error("The file manifest must include the entry and unique paths."),
      );
    const manifest = yield* readManifest(version);
    const result = yield* attempt((signal) =>
      transport.post(`${api}/artifacts/${encodeURIComponent(reference)}/uploads`, manifest, signal),
    );
    const session = yield* readUploadSession(result).pipe(Effect.map((answer) => answer.data));
    const paths = new Set(session.files.map((file) => file.path));
    const targets = new Set(session.files.map((file) => file.uploadUrl));
    if (
      !session.id.trim() ||
      !session.artifactId.trim() ||
      paths.size !== byPath.size ||
      session.files.length !== paths.size ||
      targets.size !== paths.size ||
      session.files.some(({ path, uploadUrl, multipart, partSize }) => {
        const file = byPath.get(path);
        return !file || !uploadUrl.trim() || (multipart && (!partSize || !file.size));
      })
    )
      return yield* Effect.fail(new Error("The upload session did not match the requested files."));
    yield* Effect.forEach(
      session.files,
      (remote, index) => {
        const file = byPath.get(remote.path)!;
        return uploadBytes(remote, file.size, {
          ...transport.transfer(file, index),
          complete: (url, parts, signal) => transport.post(url, { parts }, signal),
        });
      },
      { concurrency: transport.concurrency ?? 1, discard: true },
    );
    transport.publishing?.();
    const published = yield* attempt((signal) =>
      transport.post(
        `${api}/uploads/${encodeURIComponent(session.id)}/complete`,
        undefined,
        signal,
      ),
    );
    return yield* readPublication(published);
  }).pipe(Effect.withSpan("Drive.publishVersion"));
}

// Only an unpublished draft can be discarded. A lost confirmation must never delete a published version.
export function publishDraft<D, A>(
  create: () => Promise<D>,
  publish: (draft: D) => Effect.Effect<A, Error>,
  discard: (draft: D) => Promise<unknown>,
) {
  return Effect.acquireUseRelease(attempt(create), publish, (draft, exit) =>
    Exit.isFailure(exit) ? Effect.ignore(attempt(() => discard(draft))) : Effect.void,
  ).pipe(Effect.withSpan("Drive.publishDraft"));
}
