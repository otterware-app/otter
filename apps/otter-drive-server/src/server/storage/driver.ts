import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import type { UploadPart } from "@otter/contracts/drive";
import * as Data from "effect/Data";

export interface ObjectInfo {
  size: number;
  /** The SHA-256 written with the object, as hex. */
  sha256: string | null;
  etag: string;
  contentType: string | null;
}

export interface ObjectBody extends ObjectInfo {
  body: ReadableStream<Uint8Array>;
}

export interface PutOptions {
  contentType: string;
  /** Byte length of the body; providers need it for streamed bodies. */
  size: number;
  sha256?: string | undefined;
  cacheControl?: string | undefined;
}

export interface ByteRange {
  offset: number;
  length: number;
}

export type PutBody = ReadableStream<Uint8Array> | ArrayBuffer | Uint8Array<ArrayBuffer>;

export interface StorageDriver {
  put(key: string, body: PutBody, options: PutOptions): Effect.Effect<void, Error | StorageError>;
  get(key: string, range?: ByteRange): Effect.Effect<ObjectBody | null, Error | StorageError>;
  head(key: string): Effect.Effect<ObjectInfo | null, Error | StorageError>;
  /** Missing keys are not an error. */
  delete(keys: string[]): Effect.Effect<void, Error | StorageError>;
  /** Starts a multipart upload; returns its id. */
  createMultipart(
    key: string,
    options: Omit<PutOptions, "size">,
  ): Effect.Effect<string, Error | StorageError>;
  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream<Uint8Array>,
    size: number,
  ): Effect.Effect<UploadPart, Error | StorageError>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: UploadPart[],
    options: Omit<PutOptions, "size">,
  ): Effect.Effect<void, Error | StorageError>;
  abortMultipart(key: string, uploadId: string): Effect.Effect<void, Error | StorageError>;
}

/** A provider refused or failed a request; the message is safe to show. */
export class StorageError extends Data.TaggedError("StorageError")<{
  message: string;
  status: number;
  code: string;
}> {
  constructor(message: string, status: number, code: string) {
    super({ message, status, code });
  }
}

/**
 * A body with a known length, as providers require: Workers send a stream
 * through a FixedLengthStream with a Content-Length instead of chunked.
 */
export function sizedBody(body: PutBody, size: number): BodyInit {
  if (!(body instanceof ReadableStream)) return body;
  if (typeof FixedLengthStream === "undefined") return body;
  const fixed = new FixedLengthStream(size);
  void body.pipeTo(fixed.writable).catch(() => {});
  return fixed.readable;
}

// After the database rows are gone, a failed delete must not strand the remaining objects.
export function deleteAll<T>(
  items: Iterable<T>,
  remove: (item: T) => Effect.Effect<void, Error | StorageError>,
  concurrency = 1,
) {
  return Effect.validate(items, remove, {
    concurrency,
    discard: true,
  }).pipe(
    Effect.mapError(([first]) => first),
    Effect.uninterruptible,
  );
}

export function deleteKeys(
  keys: string[],
  remove: (key: string) => Effect.Effect<void, Error | StorageError>,
) {
  return deleteAll(new Set(keys), remove, 8);
}

type Info = (response: Response) => ObjectInfo;
type Failure = (response: Response, action: string) => Effect.Effect<never, Error | StorageError>;

/** What a store answered to a read; null when it has no such object. */
export const opened = Effect.fnUntraced(function* (
  response: Response,
  info: Info,
  failure: Failure,
): Effect.fn.Return<ObjectBody | null, Error | StorageError> {
  if (response.status === 404) {
    yield* attempt(async () => response.body?.cancel());
    return null;
  }
  if (!response.ok || !response.body) return yield* failure(response, "read a file");
  return { ...info(response), body: response.body };
});

export const described = Effect.fnUntraced(function* (
  response: Response,
  info: Info,
  failure: Failure,
): Effect.fn.Return<ObjectInfo | null, Error | StorageError> {
  if (response.status === 404) return null;
  if (!response.ok) return yield* failure(response, "describe a file");
  return info(response);
});
