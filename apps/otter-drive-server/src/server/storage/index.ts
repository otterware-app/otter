import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as Cache from "effect/Cache";
import { storageLocationSchema, type StorageLocation } from "@otter/contracts/drive";
import { HttpError } from "../http";
import type { Env } from "../types";
import { azureDriver } from "./azure";
import { openCredentials } from "./credentials";
import { StorageError, type StorageDriver } from "./driver";
import { r2Driver } from "./r2";
import { s3Driver } from "./s3";

const readStorageLocation = S.decodeUnknownSync(storageLocationSchema, { errors: "all" });

export { type StorageDriver } from "./driver";

/** A connected bucket, as stored. */
export interface StorageBackendRow {
  id: string;
  drive_id: string;
  name: string;
  provider: StorageLocation["provider"];
  location_json: string;
  credentials_ciphertext: string;
  created_by_user_id: string;
  created_at: string;
  verified_at: string | null;
}

/** Otterware's own R2 bucket, through the binding. */
export function otterwareStorage(env: Env): StorageDriver {
  return r2Driver(env.ARTIFACTS);
}

/** The driver for a connected bucket, from its location and credentials. */
export function driverFor(
  location: StorageLocation,
  credentials: Record<string, string>,
): StorageDriver {
  switch (location.provider) {
    case "s3":
      return s3Driver(
        {
          endpoint: location.endpoint ?? undefined,
          region: location.region,
          bucket: location.bucket,
          prefix: location.prefix,
          pathStyle: location.pathStyle,
        },
        {
          accessKeyId: credentials.accessKeyId!,
          secretAccessKey: credentials.secretAccessKey!,
        },
      );
    case "gcs":
      // Cloud Storage's XML API speaks S3 with HMAC keys.
      return s3Driver(
        {
          endpoint: "https://storage.googleapis.com",
          region: "auto",
          bucket: location.bucket,
          prefix: location.prefix,
          pathStyle: true,
        },
        {
          accessKeyId: credentials.accessKeyId!,
          secretAccessKey: credentials.secretAccessKey!,
        },
      );
    case "azure":
      return azureDriver(
        {
          account: location.account,
          container: location.container,
          prefix: location.prefix,
          endpoint: location.endpoint ?? undefined,
        },
        credentials.accountKey
          ? { accountKey: credentials.accountKey }
          : { sasToken: credentials.sasToken! },
      );
  }
}

export const backendDriver = Effect.fnUntraced(function* (
  env: Env,
  row: StorageBackendRow,
): Effect.fn.Return<StorageDriver, Error | HttpError> {
  return driverFor(
    yield* evaluate(() => readStorageLocation(JSON.parse(row.location_json))),
    yield* openCredentials(env, row.id, row.credentials_ciphertext),
  );
});

/**
 * Where a file's bytes are: Otterware's bucket for null, else the connected
 * bucket. Errors from a customer's bucket reach the client as 502s with the
 * provider's reason.
 */
export const storageFor = Effect.fnUntraced(function* (
  env: Env,
  backendId: string | null | undefined,
): Effect.fn.Return<StorageDriver, Error | HttpError> {
  if (!backendId) return otterwareStorage(env);
  const row = yield* attempt(() =>
    env.DB.prepare("SELECT * FROM storage_backend WHERE id = ?")
      .bind(backendId)
      .first<StorageBackendRow>(),
  );
  if (!row)
    return yield* Effect.fail(
      new HttpError(
        500,
        "storage_missing",
        "The storage holding this file is no longer connected.",
      ),
    );
  return yield* backendDriver(env, row);
});

/** `storageFor`, remembered per backend: for work spanning many files. */
export const storageResolver = Effect.fnUntraced(function* (env: Env) {
  const drivers = yield* Cache.make({
    capacity: Infinity,
    lookup: (id: string | null) => storageFor(env, id),
  });
  return (id: string | null | undefined) => Cache.get(drivers, id ?? null);
});

/** The storage new uploads to a folder go to: its drive's choice. */
export const uploadStorageId = Effect.fnUntraced(function* (
  env: Env,
  folderId: string,
): Effect.fn.Return<string | null, Error | HttpError> {
  const row = yield* attempt(() =>
    env.DB.prepare(
      `WITH RECURSIVE ancestors AS (
       SELECT id, parent_id, storage_backend_id FROM folder WHERE id = ?
       UNION ALL SELECT f.id, f.parent_id, f.storage_backend_id
         FROM folder f JOIN ancestors a ON f.id = a.parent_id
     ) SELECT storage_backend_id FROM ancestors WHERE parent_id IS NULL`,
    )
      .bind(folderId)
      .first<{ storage_backend_id: string | null }>(),
  );
  return row?.storage_backend_id ?? null;
});

/**
 * Proves a bucket works before anything is stored in it: write a small
 * object, describe it, read it back, delete it. The error names the step.
 */
export const probeStorage = Effect.fnUntraced(function* (
  driver: StorageDriver,
): Effect.fn.Return<void, Error | HttpError> {
  const key = `.otterdrive/probe-${crypto.randomUUID()}`;
  const body = new TextEncoder().encode("otterdrive storage check\n");
  const digest = yield* attempt(() => crypto.subtle.digest("SHA-256", body));
  const sha256 = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const step = <A>(name: string, run: () => Effect.Effect<A, Error | StorageError>) =>
    run().pipe(
      Effect.catchTag("StorageError", (error) =>
        Effect.fail(
          new HttpError(422, "storage_check_failed", `Couldn’t ${name}. ${error.message}`),
        ),
      ),
    );
  yield* Effect.acquireUseRelease(
    step("write a test file", () =>
      driver.put(key, body, {
        contentType: "text/plain",
        size: body.byteLength,
        sha256,
      }),
    ),
    () =>
      Effect.gen(function* () {
        const info = yield* step("describe the test file", () => driver.head(key));
        if (!info || info.size !== body.byteLength)
          return yield* Effect.fail(
            new HttpError(
              422,
              "storage_check_failed",
              "The test file was written, but the bucket reports it missing or a different size.",
            ),
          );
        if (info.sha256 !== sha256)
          return yield* Effect.fail(
            new HttpError(
              422,
              "storage_check_failed",
              "The bucket dropped the file’s metadata (its sha256), which Drive uses to verify uploads.",
            ),
          );
        const read = yield* step("read the test file", () => driver.get(key));
        const text = read ? yield* attempt(() => new Response(read.body).text()) : null;
        if (text !== "otterdrive storage check\n")
          return yield* Effect.fail(
            new HttpError(
              422,
              "storage_check_failed",
              "The bucket returned different bytes for the test file.",
            ),
          );
      }),
    () => step("delete the test file", () => driver.delete([key])),
  );
});
