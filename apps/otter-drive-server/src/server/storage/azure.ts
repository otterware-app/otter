import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  StorageError,
  deleteKeys,
  sizedBody,
  type ByteRange,
  type ObjectInfo,
  type PutOptions,
  type StorageDriver,
} from "./driver";
import { encodeKey } from "./s3";

/** An Azure Blob Storage container (block blobs), signed with Shared Key or a SAS. */
export interface AzureLocation {
  account: string;
  container: string;
  prefix: string;
  /** `https://<account>.blob.core.windows.net` when absent (Azurite, sovereign clouds). */
  endpoint?: string | undefined;
}

export type AzureCredentials =
  | { accountKey: string; sasToken?: undefined }
  | { sasToken: string; accountKey?: undefined };

const VERSION = "2021-08-06";

const encoder = new TextEncoder();

function base64(bytes: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * The Shared Key signature (learn.microsoft.com/rest/api/storageservices/
 * authorize-with-shared-key): standard headers in a fixed order, then the
 * x-ms- headers and the resource with its query.
 */
export const sharedKeySignature = Effect.fnUntraced(function* (
  accountKey: string,
  account: string,
  method: string,
  url: URL,
  headers: Headers,
): Effect.fn.Return<string, Error | StorageError> {
  const header = (name: string) => headers.get(name) ?? "";
  const length = header("content-length");
  const canonicalHeaders = [...headers.keys()]
    .filter((name) => name.startsWith("x-ms-"))
    .sort()
    .map((name) => `${name}:${header(name).replace(/\s+/g, " ").trim()}\n`)
    .join("");
  const params = new Map<string, string[]>();
  for (const [name, value] of url.searchParams) {
    const key = name.toLowerCase();
    params.set(key, [...(params.get(key) ?? []), value]);
  }
  const canonicalResource =
    `/${account}${url.pathname}` +
    [...params.keys()]
      .sort()
      .map((name) => `\n${name}:${params.get(name)!.sort().join(",")}`)
      .join("");
  const stringToSign = [
    method,
    header("content-encoding"),
    header("content-language"),
    length === "0" ? "" : length,
    header("content-md5"),
    header("content-type"),
    "", // Date: x-ms-date is used instead.
    header("if-modified-since"),
    header("if-match"),
    header("if-none-match"),
    header("if-unmodified-since"),
    header("range"),
    canonicalHeaders + canonicalResource,
  ].join("\n");
  const key = yield* attempt(() =>
    crypto.subtle.importKey(
      "raw",
      fromBase64(accountKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  );
  return base64(
    yield* attempt(() => crypto.subtle.sign("HMAC", key, encoder.encode(stringToSign))),
  );
});

function xmlValue(xml: string, tag: string): string | null {
  return xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1] ?? null;
}

const failure = Effect.fnUntraced(function* (
  response: Response,
  action: string,
): Effect.fn.Return<never, Error | StorageError> {
  const text = yield* attempt(() => response.text()).pipe(Effect.catch(() => Effect.succeed("")));
  const code =
    response.headers.get("x-ms-error-code") ?? xmlValue(text, "Code") ?? `http_${response.status}`;
  const message = xmlValue(text, "Message")?.split("\n")[0];
  return yield* Effect.fail(
    new StorageError(
      `The container refused to ${action}: ${code}${message ? ` (${message})` : ""}`,
      response.status,
      code,
    ),
  );
});

/** Block ids must all be the same length within a blob. */
function blockId(uploadId: string, partNumber: number): string {
  return btoa(`${uploadId}-${String(partNumber).padStart(6, "0")}`);
}

export function azureDriver(location: AzureLocation, credentials: AzureCredentials): StorageDriver {
  const endpoint = (
    location.endpoint ?? `https://${location.account}.blob.core.windows.net`
  ).replace(/\/+$/, "");
  const sas = credentials.sasToken?.replace(/^\?/, "");

  const send = Effect.fnUntraced(function* (
    method: string,
    key: string,
    query: Record<string, string>,
    init: { headers?: Record<string, string>; body?: BodyInit | null } = {},
  ): Effect.fn.Return<Response, Error | StorageError> {
    const url = new URL(
      `${endpoint}/${encodeURIComponent(location.container)}/${encodeKey(location.prefix + key)}`,
    );
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    if (sas)
      for (const [name, value] of new URLSearchParams(sas)) url.searchParams.set(name, value);
    const headers = new Headers(init.headers);
    headers.set("x-ms-date", new Date().toUTCString());
    headers.set("x-ms-version", VERSION);
    if (credentials.accountKey) {
      const signature = yield* sharedKeySignature(
        credentials.accountKey,
        location.account,
        method,
        url,
        headers,
      );
      headers.set("authorization", `SharedKey ${location.account}:${signature}`);
    }
    return yield* attempt((signal) =>
      fetch(url, { method, headers, body: init.body ?? null, signal }),
    ).pipe(
      Effect.mapError(
        (error) =>
          new StorageError(`Could not reach the container: ${error.message}`, 502, "unreachable"),
      ),
    );
  });

  const info = (response: Response): ObjectInfo => {
    const range = response.headers.get("content-range");
    const total = range?.split("/")[1];
    return {
      size: Number(total && total !== "*" ? total : response.headers.get("content-length")),
      sha256: response.headers.get("x-ms-meta-sha256"),
      etag: response.headers.get("etag") ?? "",
      contentType: response.headers.get("content-type"),
    };
  };

  const blobHeaders = (
    options: Omit<PutOptions, "size">,
    prefix: "content" | "x-ms-blob-content",
  ) => {
    const result: Record<string, string> = {
      [`${prefix}-type`]: options.contentType,
    };
    if (options.sha256) result["x-ms-meta-sha256"] = options.sha256;
    if (options.cacheControl) result["x-ms-blob-cache-control"] = options.cacheControl;
    return result;
  };

  return {
    put: Effect.fnUntraced(function* (key, body, options) {
      const response = yield* send(
        "PUT",
        key,
        {},
        {
          headers: {
            ...blobHeaders(options, "content"),
            "x-ms-blob-type": "BlockBlob",
            "content-length": String(options.size),
          },
          body: sizedBody(body, options.size),
        },
      );
      if (!response.ok) yield* failure(response, "store a file");
    }),
    get: Effect.fnUntraced(function* (key, range?: ByteRange) {
      const response = yield* send(
        "GET",
        key,
        {},
        {
          headers: range
            ? {
                "x-ms-range": `bytes=${range.offset}-${range.offset + range.length - 1}`,
              }
            : {},
        },
      );
      if (response.status === 404) {
        yield* attempt(async () => response.body?.cancel());
        return null;
      }
      if (!response.ok || !response.body) return yield* failure(response, "read a file");
      return { ...info(response), body: response.body };
    }),
    head: Effect.fnUntraced(function* (key) {
      const response = yield* send("HEAD", key, {});
      if (response.status === 404) return null;
      if (!response.ok) return yield* failure(response, "describe a file");
      return info(response);
    }),
    delete: Effect.fnUntraced(function* (keys) {
      yield* deleteKeys(
        keys,
        Effect.fnUntraced(function* (key) {
          const response = yield* send("DELETE", key, {});
          if (!response.ok && response.status !== 404) yield* failure(response, "delete a file");
        }),
      );
    }),
    // Multipart is Put Block, then Put Block List; there's nothing to start,
    // and uncommitted blocks expire on their own.
    createMultipart: () => Effect.sync(() => crypto.randomUUID().replace(/-/g, "")),
    uploadPart: Effect.fnUntraced(function* (key, uploadId, partNumber, body, size) {
      const id = blockId(uploadId, partNumber);
      const response = yield* send(
        "PUT",
        key,
        { comp: "block", blockid: id },
        {
          headers: { "content-length": String(size) },
          body: sizedBody(body, size),
        },
      );
      if (!response.ok) yield* failure(response, "store a part");
      return { partNumber, etag: id };
    }),
    completeMultipart: Effect.fnUntraced(function* (key, uploadId, parts, options) {
      const xml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${parts
        .map((part) => `<Latest>${blockId(uploadId, part.partNumber)}</Latest>`)
        .join("")}</BlockList>`;
      const response = yield* send(
        "PUT",
        key,
        { comp: "blocklist" },
        {
          headers: {
            ...blobHeaders(options, "x-ms-blob-content"),
            "content-type": "application/xml",
            "content-length": String(encoder.encode(xml).length),
          },
          body: xml,
        },
      );
      if (!response.ok) yield* failure(response, "finish a multipart upload");
    }),
    abortMultipart: () => Effect.void,
  };
}
