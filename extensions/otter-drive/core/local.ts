import type * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  attempt,
  backendCache,
  commit,
  getOtterUser,
  platform,
  sha256Hex,
  utf8Decode,
  utf8Encode,
} from "@otter/core/extension-kit";
import type { DrivePreview } from "../shared/operations.ts";
import { keptPreview } from "./answers.ts";

const readPreview = S.decodeUnknownOption(keptPreview);

const LISTS = "otter-drive/lists";
const DOCUMENTS = "otter-drive/documents";
const FILES = "otter-drive/files";
const MAX_DOCUMENT = 20 * 1024 * 1024;
const MAX_DOCUMENTS = 500 * 1024 * 1024;

/** What was kept, or null when there is nothing, or nothing this version reads. */
const readJson = (path: string): Effect.Effect<unknown> =>
  attempt(async () => {
    const bytes = await platform().files.read(path);
    return bytes?.length ? JSON.parse(utf8Decode(bytes)) : null;
  }).pipe(Effect.catch(() => Effect.succeed(null)));

/** A list's file: by the Otter account too, so another account's never shows. */
const listPath = (user: string, key: string) =>
  Effect.map(sha256Hex(`${user}\n${key}`), (name) => `${LISTS}/${name}.json`);

export const savedList = Effect.fnUntraced(function* <A>(
  list: (input: unknown) => Result.Result<A, S.SchemaError>,
  user: string,
  key: string,
) {
  const saved = yield* readJson(yield* listPath(user, key));
  if (!saved || typeof saved !== "object" || !("at" in saved) || !("data" in saved)) return null;
  const result = list(saved.data);
  return result._tag === "Success" && typeof saved.at === "number"
    ? { at: saved.at, data: result.success }
    : null;
});

const storage = backendCache(() => ({ lock: Semaphore.makeUnsafe(1), generation: 0 }));
export const keeping = () => storage().generation;

// Deleting an old account's cache waits for writes already handed to the filesystem.
function write(owner: string, since: number, operation: Effect.Effect<void, Error>) {
  return Effect.suspend(() => {
    const host = storage();
    const wanted = Effect.suspend(() =>
      host !== storage() || host.generation !== since || getOtterUser()?.id !== owner
        ? Effect.fail(new Error("Sign in to Otter to use Otter Drive."))
        : Effect.void,
    );
    return commit(
      Semaphore.withPermit(
        host.lock,
        wanted.pipe(Effect.andThen(operation), Effect.andThen(wanted)),
      ),
    );
  });
}

/** Nobody waits for it, and what can't be kept is asked for again. */
const later = (work: Effect.Effect<void, Error>) =>
  Effect.asVoid(Effect.forkDetach(Effect.ignore(work), { startImmediately: true }));

export const saveList = (user: string, key: string, data: unknown) =>
  Effect.suspend(() =>
    later(
      write(
        user,
        keeping(),
        Effect.gen(function* () {
          const path = yield* listPath(user, key);
          const list = JSON.stringify({ at: Date.now(), data });
          yield* attempt(() => platform().files.write(path, list));
        }),
      ),
    ),
  );

/**
 * A version kept here, by the account and the folder it was opened in too: another account's is
 * never shown, and one is shown before Drive is asked only while its folder's drive is on.
 */
export type Kept = { user: string; folder: string | undefined; id: string; version: number };

const keyOf = (k: Kept) => sha256Hex(`${k.user}\n${k.folder ?? ""}\n${k.id}\n${k.version}`);

export const savedDocument = Effect.fnUntraced(function* (kept: Kept) {
  const saved = yield* readJson(`${DOCUMENTS}/${yield* keyOf(kept)}.json`);
  return Option.getOrNull(readPreview(saved));
});

export const saveDocument = (kept: Kept, preview: DrivePreview, since: number) =>
  later(
    write(
      kept.user,
      since,
      Effect.gen(function* () {
        const bytes = utf8Encode(JSON.stringify(preview));
        if (bytes.length > MAX_DOCUMENT) return;
        const path = `${DOCUMENTS}/${yield* keyOf(kept)}.json`;
        yield* attempt(() => platform().files.write(path, bytes));
        yield* prune(DOCUMENTS);
      }),
    ),
  );

/** A version's file kept whole, for the app to draw from where it is (an image, a PDF). */
export const keptFile = Effect.fnUntraced(function* (kept: Kept) {
  const name = `${yield* keyOf(kept)}.`;
  const files = yield* attempt(() => platform().files.list(FILES)).pipe(
    Effect.catch(() => Effect.succeed([])),
  );
  // A write's `.next` is a file not yet whole.
  const found = files.find((f) => f.name.startsWith(name) && !f.name.endsWith(".next"));
  return found ? `${FILES}/${found.name}` : null;
});

/** Kept by its extension too: the app's views know a file by it. */
export const keepFile = Effect.fnUntraced(function* (
  kept: Kept,
  extension: string,
  bytes: Uint8Array,
  since: number,
) {
  const path = `${FILES}/${yield* keyOf(kept)}.${extension}`;
  yield* write(
    kept.user,
    since,
    attempt(() => platform().files.write(path, bytes)).pipe(
      Effect.andThen(Effect.ignore(prune(FILES))),
    ),
  );
  return path;
});

const prune = Effect.fnUntraced(function* (dir: string) {
  const files = yield* attempt(() => platform().files.list(dir));
  let total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= MAX_DOCUMENTS) return;
  files.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const f of files) {
    if (total <= MAX_DOCUMENTS) break;
    yield* Effect.ignore(attempt(() => platform().files.remove(`${dir}/${f.name}`)));
    total -= f.size;
  }
});

export const forgetAll = Effect.suspend(() => {
  const host = storage();
  host.generation++;
  const { files } = platform();
  return commit(
    Semaphore.withPermit(
      host.lock,
      Effect.forEach(
        [LISTS, DOCUMENTS, FILES],
        (dir) =>
          Effect.gen(function* () {
            const entries = yield* attempt(() => files.list(dir)).pipe(
              Effect.catch(() => Effect.succeed([])),
            );
            yield* Effect.forEach(
              entries,
              (file) => Effect.ignore(attempt(() => files.remove(`${dir}/${file.name}`))),
              { concurrency: 4, discard: true },
            );
          }),
        { discard: true },
      ),
    ),
  );
});
