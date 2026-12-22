import * as Effect from "effect/Effect";
import {
  UserError,
  attempt,
  evaluate,
  fromBase64,
  type Platform,
  sha256Hex,
} from "@otter/core/extension-kit";
import { publishDraft, publishVersion } from "@otter/shared/drive-upload";
import { type Session, API } from "./account.ts";
import * as answers from "./answers.ts";
import { ask, request } from "./transport.ts";
import { slugFor, safeName } from "./names.ts";
import { ref, artifact } from "./documents.ts";
import { forget } from "./cache.ts";
import { reachable } from "./folders.ts";
import { documentAccess } from "./access.ts";

export type LocalFile = { path: string; contentType: string; bytes: Uint8Array };

const prepare = Effect.fn("Drive.prepare")(function* (file: LocalFile) {
  const size = file.bytes.length;
  if (size > 100 * 1024 * 1024)
    return yield* Effect.fail(new UserError(`${file.path} is over 100 MB.`));
  const sha256 = yield* attempt(() => sha256Hex(file.bytes));
  return { ...file, size, sha256 };
});

function transfer(
  auth: Session,
  folderId: string | undefined,
  id: string,
  file: LocalFile & { sha256: string; size: number },
  label: string,
  expectedCurrentVersion: number,
  baseVersion?: number,
) {
  return publishVersion(
    id,
    {
      label,
      entryPath: file.path,
      expectedCurrentVersion,
      baseVersion,
      files: [file],
    },
    {
      post: (path, body, signal) =>
        Effect.runPromise(
          request(path, {
            init: { method: "POST", body: JSON.stringify(body) },
            auth,
            folder: folderId,
          }),
          { signal },
        ),
      transfer: ({ bytes, sha256, contentType }) => ({
        put: ({ url, start, end, signal }) =>
          Effect.runPromise(
            request(url, {
              init: {
                method: "PUT",
                headers: { "content-type": contentType, "x-content-sha256": sha256 },
                body: bytes.subarray(start, end) as BodyInit,
              },
              auth,
              folder: folderId,
            }),
            { signal },
          ),
      }),
    },
  ).pipe(
    Effect.map((done) => {
      forget(id);
      return artifact(done.data.artifact);
    }),
  );
}

export const publishFile = Effect.fn("Drive.publishFile")(function* (
  auth: Session,
  folderId: string,
  file: LocalFile,
  meta: { title: string; description: string },
) {
  const prepared = yield* prepare(file);
  const title = meta.title.trim().slice(0, 200) || file.path;
  const label = "Saved from Otter";
  return yield* publishDraft(
    () =>
      Effect.runPromise(
        ask(answers.made, `${API}/artifacts`, {
          init: {
            method: "POST",
            body: JSON.stringify({
              slug: slugFor(title),
              title,
              description: meta.description.slice(0, 2_000),
              entryPath: file.path,
              label,
            }),
          },
          auth,
          folder: folderId,
        }),
      ).then(({ data }) => data),
    ({ id }) => transfer(auth, folderId, id, prepared, label, 0),
    ({ id }) =>
      Effect.runPromise(
        request(`${API}/artifacts/${ref(id)}/draft`, {
          init: { method: "DELETE" },
          auth,
          folder: folderId,
        }),
      ),
  );
});

export const uploadVersion = Effect.fn("Drive.uploadVersion")(function* (
  auth: Session,
  folderId: string | undefined,
  id: string,
  file: LocalFile,
  label: string,
  expected: number,
  baseVersion?: number,
) {
  return yield* transfer(auth, folderId, id, yield* prepare(file), label, expected, baseVersion);
});

const titleOf = (name: string) => name.replace(/\.[^.]+$/, "") || name;

export const uploadPicked = Effect.fn("Drive.uploadPicked")(function* (
  folderId: string,
  files: Platform["userFiles"],
) {
  const auth = yield* reachable(folderId);
  const picked = yield* attempt(() => files.pick());
  return yield* Effect.forEach(picked, (f) =>
    publishFile(
      auth,
      folderId,
      {
        path: safeName(f.name) || "file",
        contentType: f.mimeType || "application/octet-stream",
        bytes: f.bytes,
      },
      { title: titleOf(f.name), description: "" },
    ),
  );
});

export const uploadBytes = Effect.fn("Drive.uploadBytes")(function* (
  folderId: string,
  file: { name: string; type: string; base64: string },
) {
  const auth = yield* reachable(folderId);
  const bytes = yield* evaluate(() => fromBase64(file.base64));
  return yield* publishFile(
    auth,
    folderId,
    {
      path: safeName(file.name) || "file",
      contentType: file.type || "application/octet-stream",
      bytes,
    },
    { title: titleOf(file.name), description: "" },
  );
});

export const uploadNewVersion = Effect.fn("Drive.uploadNewVersion")(function* (
  id: string,
  folderId: string | undefined,
  files: Platform["userFiles"],
) {
  const { auth, folder, raw } = yield* documentAccess(id, folderId);
  const [f] = yield* attempt(() => files.pick());
  if (!f) return null;
  return yield* uploadVersion(
    auth,
    folder,
    id,
    {
      path: safeName(f.name) || "file",
      contentType: f.mimeType || "application/octet-stream",
      bytes: f.bytes,
    },
    `Uploaded ${safeName(f.name)}`.slice(0, 300),
    // Promoting a previous version changes its number but leaves this count alone.
    raw.versionCount,
  );
});
