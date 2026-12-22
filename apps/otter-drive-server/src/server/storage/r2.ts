import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  deleteAll,
  type ByteRange,
  type ObjectBody,
  type ObjectInfo,
  type PutBody,
  type PutOptions,
  type StorageDriver,
} from "./driver";

function info(object: R2Object): ObjectInfo {
  return {
    size: object.size,
    sha256: object.customMetadata?.sha256 ?? null,
    etag: object.httpEtag,
    contentType: object.httpMetadata?.contentType ?? null,
  };
}

function metadata(options: Omit<PutOptions, "size">) {
  return {
    httpMetadata: {
      contentType: options.contentType,
      ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}),
    },
    ...(options.sha256 ? { customMetadata: { sha256: options.sha256 } } : {}),
  };
}

/** Otterware's own bucket, through the Worker's R2 binding. */
export function r2Driver(bucket: R2Bucket): StorageDriver {
  return {
    put: Effect.fnUntraced(function* (key: string, body: PutBody, options: PutOptions) {
      yield* attempt(() => bucket.put(key, body, metadata(options)));
    }),
    get: Effect.fnUntraced(function* (
      key: string,
      range?: ByteRange,
    ): Effect.fn.Return<ObjectBody | null, Error> {
      const object = yield* attempt(() => bucket.get(key, range ? { range } : undefined));
      return object ? { ...info(object), body: object.body } : null;
    }),
    head: Effect.fnUntraced(function* (key: string) {
      const object = yield* attempt(() => bucket.head(key));
      return object ? info(object) : null;
    }),
    delete(keys: string[]) {
      const unique = [...new Set(keys)];
      const batches: string[][] = [];
      for (let index = 0; index < unique.length; index += 1000)
        batches.push(unique.slice(index, index + 1000));
      return deleteAll(batches, (batch) => attempt(() => bucket.delete(batch)));
    },
    createMultipart: Effect.fnUntraced(function* (key, options) {
      return (yield* attempt(() => bucket.createMultipartUpload(key, metadata(options)))).uploadId;
    }),
    uploadPart: Effect.fnUntraced(function* (key, uploadId, partNumber, body) {
      const part = yield* attempt(() =>
        bucket.resumeMultipartUpload(key, uploadId).uploadPart(partNumber, body),
      );
      return { partNumber: part.partNumber, etag: part.etag };
    }),
    completeMultipart: Effect.fnUntraced(function* (key, uploadId, parts) {
      yield* attempt(() => bucket.resumeMultipartUpload(key, uploadId).complete(parts));
    }),
    abortMultipart: Effect.fnUntraced(function* (key, uploadId) {
      yield* attempt(() => bucket.resumeMultipartUpload(key, uploadId).abort());
    }),
  };
}
