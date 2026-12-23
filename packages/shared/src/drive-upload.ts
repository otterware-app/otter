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
import { OperationFailed } from "@otter/contracts/failures";

type Transfer<E> = {
  put: (range: {
    url: string;
    start: number;
    /** Exclusive, as for Blob.slice and Uint8Array.subarray. */
    end: number;
  }) => Effect.Effect<unknown, E>;
  complete: (url: string, parts: UploadPart[]) => Effect.Effect<unknown, E>;
  progress?: (part: number, count: number) => void;
  concurrency?: number;
};
const readUrl = S.decodeUnknownEffect(S.URLFromString);
const readPart = S.decodeUnknownResult(multipartUploadPartResponseSchema);

export const uploadBytes = Effect.fn("Drive.uploadBytes")(function* <E>(
  remote: UploadSession["files"][number],
  size: number,
  transfer: Transfer<E>,
) {
  if (!remote.multipart) {
    yield* transfer.put({ url: remote.uploadUrl, start: 0, end: size });
    return;
  }
  const { partSize } = remote;
  if (!partSize || !Number.isSafeInteger(partSize) || partSize < 1)
    return yield* Effect.fail(
      new OperationFailed({ message: "The upload session omitted its part size." }),
    );
  const count = Math.ceil(size / partSize);
  if (!count)
    return yield* Effect.fail(
      new OperationFailed({ message: "Cannot upload an empty multipart file." }),
    );
  const target = yield* readUrl(remote.uploadUrl);
  const parts = yield* Effect.forEach(
    Array.from({ length: count }, (_, i) => i + 1),
    (partNumber) =>
      Effect.gen(function* () {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(size, start + partSize);
        const url = new URL(target);
        url.searchParams.set("part", String(partNumber));
        const result = yield* transfer.put({ url: url.toString(), start, end });
        const receipt = readPart(result);
        if (receipt._tag === "Failure" || receipt.success.data.partNumber !== partNumber)
          return yield* Effect.fail(
            new OperationFailed({ message: "Otter Drive didn't confirm part of the upload." }),
          );
        transfer.progress?.(partNumber, count);
        return receipt.success.data;
      }),
    { concurrency: transfer.concurrency ?? 1 },
  );
  target.pathname += "/complete";
  yield* transfer.complete(target.toString(), parts);
});

const api = `/api/${API_VERSION}`;
const readPublication = S.decodeUnknownEffect(completeUploadResponseSchema);

const readUploadSession = S.decodeUnknownEffect(uploadSessionResponseSchema);

const readManifest = S.decodeUnknownEffect(createUploadInputSchema);

export function publishVersion<File extends ArtifactFile, E>(
  reference: string,
  version: Omit<CreateUploadInput, "files"> & { files: File[] },
  transport: {
    post: (path: string, body: unknown) => Effect.Effect<unknown, E>;
    transfer: (file: File, index: number) => Omit<Transfer<E>, "complete">;
    concurrency?: number;
    publishing?: () => void;
  },
) {
  return Effect.gen(function* () {
    const byPath = new Map(version.files.map((file) => [file.path, file]));
    if (!byPath.size || byPath.size !== version.files.length || !byPath.has(version.entryPath))
      return yield* Effect.fail(
        new OperationFailed({
          message: "The file manifest must include the entry and unique paths.",
        }),
      );
    const manifest = yield* readManifest(version);
    const result = yield* transport.post(
      `${api}/artifacts/${encodeURIComponent(reference)}/uploads`,
      manifest,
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
      return yield* Effect.fail(
        new OperationFailed({ message: "The upload session did not match the requested files." }),
      );
    yield* Effect.forEach(
      session.files,
      (remote, index) => {
        const file = byPath.get(remote.path)!;
        return uploadBytes(remote, file.size, {
          ...transport.transfer(file, index),
          complete: (url, parts) => transport.post(url, { parts }),
        });
      },
      { concurrency: transport.concurrency ?? 1, discard: true },
    );
    transport.publishing?.();
    const published = yield* transport.post(
      `${api}/uploads/${encodeURIComponent(session.id)}/complete`,
      undefined,
    );
    return yield* readPublication(published);
  }).pipe(Effect.withSpan("Drive.publishVersion"));
}

// Only an unpublished draft can be discarded. A lost confirmation must never delete a published version.
export function publishDraft<D, A, E, E2, E3>(
  create: Effect.Effect<D, E>,
  publish: (draft: D) => Effect.Effect<A, E2>,
  discard: (draft: D) => Effect.Effect<unknown, E3>,
) {
  return Effect.acquireUseRelease(create, publish, (draft, exit) =>
    Exit.isFailure(exit) ? Effect.ignore(discard(draft)) : Effect.void,
  ).pipe(Effect.withSpan("Drive.publishDraft"));
}
