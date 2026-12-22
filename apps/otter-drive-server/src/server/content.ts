import type { SqlError } from "effect/sql/SqlError";
import { D1Client } from "@effect/sql-d1/D1Client";
import * as S from "effect/Schema";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { decodeFirst, storedJson } from "./database";
import { HttpError } from "./http";
import { artifactAccess, linkOpensDocument } from "./access";
import type { Env } from "./types";
import { storageFor } from "./storage";

const FolderIdRow = S.Struct({ folder_id: S.String });
const ApiKeyRow = S.Struct({ metadata: storedJson, permissions: storedJson });
const readPermissions = S.decodeUnknownEffect(
  S.Struct({ artifact: S.optional(S.NullOr(S.Array(S.String))) }),
);
const readMetadata = S.decodeUnknownEffect(S.Struct({ folderId: S.optional(S.NullOr(S.String)) }));
const PreviewStorageBackendIdRow = S.Struct({ preview_storage_backend_id: S.NullOr(S.String) });

const grantSchema = S.Struct({
  principal: S.Union([
    S.Struct({ userId: S.String, keyId: S.optional(S.String) }),
    S.Struct({ service: S.Literal(true) }),
    S.Struct({ linkId: S.String }),
  ]),
  artifactId: S.String,
  versionId: S.String,
  entryPath: S.String,
  expiresAt: S.Finite,
  nonce: S.String,
});
const readGrant = S.decodeUnknownSync(
  S.Struct({ ...grantSchema.fields, principal: S.optional(grantSchema.fields.principal) }),
);

type GrantPayload = typeof grantSchema.Type;
const thumbnailSchema = S.Struct({ r2Key: S.String, expiresAt: S.Finite });
type ThumbnailGrantPayload = typeof thumbnailSchema.Type;
const readThumbnail = S.decodeUnknownSync(thumbnailSchema, { errors: "all" });
const ContentFileRow = S.Struct({
  path: S.String,
  content_type: S.String,
  size: S.Number,
  r2_key: S.String,
  sha256: S.String,
  storage_backend_id: S.NullOr(S.String),
});
type ContentFileRow = typeof ContentFileRow.Type;

const encoder = new TextEncoder();

/** How long a grant in a preview URL lasts: long enough to open it. */
const GRANT_SECONDS = 5 * 60;
/**
 * How long the content cookie lasts once a preview is open. A video keeps
 * requesting ranges while it plays and seeks, so this outlives the URL grant.
 */
const SESSION_SECONDS = 4 * 60 * 60;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

const signingKey = Effect.fnUntraced(function* (
  env: Env,
): Effect.fn.Return<CryptoKey, Error | HttpError> {
  return yield* attempt(() =>
    crypto.subtle.importKey(
      "raw",
      encoder.encode(env.CONTENT_SIGNING_KEY),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    ),
  );
});

const signGrant = Effect.fnUntraced(function* (env: Env, payload: object) {
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const signKey = yield* signingKey(env);
  const signature = yield* attempt(() => crypto.subtle.sign("HMAC", signKey, encoder.encode(body)));
  return `${body}.${base64Url(new Uint8Array(signature))}`;
});

/** The JSON a grant carries, once its signature is checked. */
const openGrant = Effect.fnUntraced(function* (
  env: Env,
  token: string,
  invalid: string,
): Effect.fn.Return<string, Error | HttpError> {
  const refused = new HttpError(401, "invalid_grant", invalid);
  const [body, signature] = token.split(".");
  if (!body || !signature) return yield* Effect.fail(refused);
  const signKey = yield* signingKey(env);
  const valid = yield* attempt(() =>
    crypto.subtle.verify(
      "HMAC",
      signKey,
      decodeBase64Url(signature) as unknown as BufferSource,
      encoder.encode(body),
    ),
  );
  if (!valid) return yield* Effect.fail(refused);
  return new TextDecoder().decode(decodeBase64Url(body));
});

export const signContentGrant = Effect.fnUntraced(function* (
  env: Env,
  input: Omit<GrantPayload, "expiresAt" | "nonce">,
  seconds = GRANT_SECONDS,
): Effect.fn.Return<string, Error | HttpError> {
  const payload: GrantPayload = {
    ...input,
    expiresAt: Math.floor(Date.now() / 1_000) + seconds,
    nonce: crypto.randomUUID(),
  };
  return yield* signGrant(env, payload);
});

export const signThumbnailGrant = Effect.fnUntraced(function* (
  env: Env,
  r2Key: string,
): Effect.fn.Return<string, Error | HttpError> {
  const payload: ThumbnailGrantPayload = {
    r2Key,
    expiresAt: (Math.floor(Date.now() / 300_000) + 2) * 300,
  };
  return yield* signGrant(env, payload);
});

const verifyContentGrant = Effect.fnUntraced(function* (
  env: Env,
  token: string,
): Effect.fn.Return<GrantPayload, Error | HttpError> {
  const grant = yield* openGrant(env, token, "Invalid content grant.");
  const payload = yield* evaluate(() => readGrant(JSON.parse(grant)));
  if (payload.expiresAt < Math.floor(Date.now() / 1_000)) {
    return yield* Effect.fail(new HttpError(401, "expired_grant", "The content grant expired."));
  }
  if (!payload.principal)
    return yield* Effect.fail(
      new HttpError(401, "invalid_grant", "Reopen this document to refresh access."),
    );
  return { ...payload, principal: payload.principal };
});

const assertGrantAccess = Effect.fnUntraced(function* (grant: GrantPayload) {
  const sql = yield* D1Client;

  if ("service" in grant.principal) return;
  if ("linkId" in grant.principal) {
    if (!(yield* linkOpensDocument(grant.principal.linkId, grant.artifactId)))
      return yield* Effect.fail(new HttpError(403, "access_revoked", "This link no longer works."));
    return;
  }
  const { userId, keyId } = grant.principal;
  const row =
    yield* sql`SELECT a.folder_id FROM artifact a JOIN user u ON u.id=${userId} WHERE a.id=${grant.artifactId} AND coalesce(u.banned,0)=0`.pipe(
      decodeFirst(FolderIdRow),
    );
  if (!row)
    return yield* Effect.fail(new HttpError(403, "access_revoked", "Document access was removed."));
  let keyScope: string | null = null;
  if (keyId) {
    const key = yield* sql`SELECT coalesce(nullif(metadata, ''), '{}') AS metadata, permissions
        FROM apikey WHERE id=${keyId} AND referenceId=${userId} AND enabled=1 AND (expiresAt IS NULL OR expiresAt>${new Date().toISOString()})`.pipe(
      decodeFirst(ApiKeyRow),
    );
    if (key && key.permissions === undefined)
      return yield* Effect.fail(new Error("Invalid API key permissions"));
    if (!key || !(yield* readPermissions(key.permissions)).artifact?.includes("read"))
      return yield* Effect.fail(
        new HttpError(403, "access_revoked", "API key access was removed."),
      );
    if (key.metadata === undefined)
      return yield* Effect.fail(new Error("Invalid API key metadata"));
    keyScope = (yield* readMetadata(key.metadata)).folderId ?? null;
  }
  const role = yield* artifactAccess(
    { userId, keyScopeId: keyScope },
    { id: grant.artifactId, folder_id: row.folder_id },
  );
  if (!role)
    return yield* Effect.fail(new HttpError(403, "access_revoked", "Document access was removed."));
});

const verifyThumbnailGrant = Effect.fnUntraced(function* (
  env: Env,
  token: string,
): Effect.fn.Return<ThumbnailGrantPayload, Error | HttpError> {
  const grant = yield* openGrant(env, token, "Invalid thumbnail grant.");
  const payload = yield* evaluate(() => readThumbnail(JSON.parse(grant)));
  if (payload.expiresAt < Math.floor(Date.now() / 1_000)) {
    return yield* Effect.fail(new HttpError(401, "expired_grant", "The thumbnail grant expired."));
  }
  return payload;
});

function assertContentOrigin(request: Request, env: Env): void {
  const actual = new URL(request.url);
  const expected = new URL(env.CONTENT_URL);
  const local = ["localhost", "127.0.0.1"].includes(actual.hostname);
  if (!local && actual.host !== expected.host) {
    throw new HttpError(404, "not_found", "Content endpoint not found.");
  }
}

function contentCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === "otw_content") return value.join("=");
  }
  return null;
}

export const startContentSession = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  token: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  yield* evaluate(() => assertContentOrigin(request, env));
  const grant = yield* verifyContentGrant(env, token);
  yield* assertGrantAccess(grant);
  const sessionSeconds = "service" in grant.principal ? GRANT_SECONDS : SESSION_SECONDS;
  const session = yield* signContentGrant(
    env,
    {
      principal: grant.principal,
      artifactId: grant.artifactId,
      versionId: grant.versionId,
      entryPath: grant.entryPath,
    },
    sessionSeconds,
  );
  const destination = new URL(
    `/raw/a/${grant.artifactId}/${grant.versionId}/${grant.entryPath}`,
    env.CONTENT_URL,
  );
  const headers = new Headers({
    location: destination.toString(),
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  const secure = env.CONTENT_URL.startsWith("https://") ? "; Secure" : "";
  headers.append(
    "set-cookie",
    `otw_content=${session}; Path=/raw/a/${grant.artifactId}/${grant.versionId}/; HttpOnly; SameSite=Lax; Max-Age=${sessionSeconds}${secure}`,
  );
  return new Response(null, { status: 302, headers });
});

/**
 * The byte range a `Range` header asks for. `null` serves the whole file:
 * no header, one we don't understand, or several ranges at once.
 */
export function requestedRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | "unsatisfiable" | null {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const [, start = "", end = ""] = match;
  if (!start && !end) return null;
  if (!start) {
    const suffix = Number(end);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const offset = Number(start);
  const last = end ? Number(end) : size - 1;
  if (offset >= size) return "unsatisfiable";
  if (last < offset) return null;
  return { offset, length: Math.min(last, size - 1) - offset + 1 };
}

export const unsatisfiable = (size: number) =>
  new Response(null, {
    status: 416,
    headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" },
  });

export const serveRawContent = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  artifactId: string,
  versionId: string,
  path: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  yield* evaluate(() => assertContentOrigin(request, env));
  const token = contentCookie(request);
  if (!token)
    return yield* Effect.fail(
      new HttpError(401, "content_login_required", "Content grant required."),
    );
  const grant = yield* verifyContentGrant(env, token);
  yield* assertGrantAccess(grant);
  if (grant.artifactId !== artifactId || grant.versionId !== versionId) {
    return yield* Effect.fail(
      new HttpError(403, "grant_scope_mismatch", "Content grant scope mismatch."),
    );
  }
  const file =
    yield* sql`SELECT path, content_type, size, r2_key, sha256, storage_backend_id FROM artifact_file
     WHERE version_id = ${versionId} AND path = ${path}`.pipe(decodeFirst(ContentFileRow));
  if (!file)
    return yield* Effect.fail(new HttpError(404, "file_not_found", "Document file not found."));
  // A version's files never change: one the browser kept is checked for access (above) and not
  // sent again.
  const etag = `"${file.sha256}"`;
  const cached = `private, no-cache`;
  if (
    request.headers
      .get("if-none-match")
      ?.split(",")
      .some((tag) => tag.trim() === etag)
  )
    return new Response(null, {
      status: 304,
      headers: { etag, "cache-control": cached },
    });
  // Ranges let video and audio seek, and Safari won't play media without them.
  const range = requestedRange(request.headers.get("range"), file.size);
  if (range === "unsatisfiable") return unsatisfiable(file.size);
  const object = yield* (yield* storageFor(env, file.storage_backend_id)).get(
    file.r2_key,
    range ?? undefined,
  );
  if (!object)
    return yield* Effect.fail(new HttpError(404, "file_not_found", "Document body not found."));
  const headers = new Headers({
    "content-type": file.content_type,
    "content-length": String(range ? range.length : file.size),
    "accept-ranges": "bytes",
    "cache-control": cached,
    etag,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "same-site",
  });
  if (file.content_type.includes("text/html")) {
    headers.set(
      "content-security-policy",
      "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals",
    );
  }
  if (!range) return new Response(object.body, { headers });
  headers.set(
    "content-range",
    `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`,
  );
  return new Response(object.body, { status: 206, headers });
});

export const serveThumbnail = Effect.fnUntraced(function* (
  request: Request,
  env: Env,
  token: string,
): Effect.fn.Return<Response, Error | SqlError | HttpError, D1Client> {
  const sql = yield* D1Client;

  yield* evaluate(() => assertContentOrigin(request, env));
  const grant = yield* verifyThumbnailGrant(env, token);
  if (!grant.r2Key.startsWith("previews/")) {
    return yield* Effect.fail(new HttpError(401, "invalid_grant", "Invalid thumbnail grant."));
  }
  // previews/<artifact>/<version>.jpg: its version says where it's stored.
  const versionId = grant.r2Key.split("/")[2]?.replace(/\.jpg$/, "") ?? "";
  const version =
    yield* sql`SELECT preview_storage_backend_id FROM artifact_version WHERE id = ${versionId} AND preview_r2_key = ${grant.r2Key}`.pipe(
      decodeFirst(PreviewStorageBackendIdRow),
    );
  if (!version)
    return yield* Effect.fail(new HttpError(404, "thumbnail_not_found", "Thumbnail not found."));
  const object = yield* (yield* storageFor(env, version.preview_storage_backend_id)).get(
    grant.r2Key,
  );
  if (!object)
    return yield* Effect.fail(new HttpError(404, "thumbnail_not_found", "Thumbnail not found."));
  return new Response(object.body, {
    headers: {
      "content-type": object.contentType ?? "image/jpeg",
      "content-length": String(object.size),
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-site",
      "referrer-policy": "no-referrer",
    },
  });
});
