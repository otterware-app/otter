import * as Effect from "effect/Effect";
import type { UploadPart } from "@otter/contracts/drive";
import { attempt } from "@otter/shared/effects";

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
  put(key: string, body: PutBody, options: PutOptions): Promise<void>;
  get(key: string, range?: ByteRange): Promise<ObjectBody | null>;
  head(key: string): Promise<ObjectInfo | null>;
  /** Missing keys are not an error. */
  delete(keys: string[]): Promise<void>;
  /** Starts a multipart upload; returns its id. */
  createMultipart(key: string, options: Omit<PutOptions, "size">): Promise<string>;
  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream<Uint8Array>,
    size: number,
  ): Promise<UploadPart>;
  completeMultipart(
    key: string,
    uploadId: string,
    parts: UploadPart[],
    options: Omit<PutOptions, "size">,
  ): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

/** A provider refused or failed a request; the message is safe to show. */
export class StorageError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "StorageError";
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
  remove: (item: T) => Promise<void>,
  concurrency = 1,
) {
  return Effect.runPromise(
    Effect.validate(items, (item) => attempt(() => remove(item)), {
      concurrency,
      discard: true,
    }).pipe(Effect.mapError(([first]) => first)),
  );
}

export function deleteKeys(keys: string[], remove: (key: string) => Promise<void>) {
  return deleteAll(new Set(keys), remove, 8);
}
