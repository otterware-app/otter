import { ProviderSignedOut } from "@otter/contracts/failures";
import * as Clock from "effect/Clock";
import type * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  Files,
  backendState,
  commit,
  commitLater,
  getOtterUser,
  readJson,
  sha256Hex,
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

const storage = backendState(() => ({ lock: Semaphore.makeUnsafe(1), generation: 0 }));
export const keeping = Effect.map(storage, ({ generation }) => generation);

const write = Effect.fnUntraced(function* (
  owner: string,
  since: number,
  operation: Effect.Effect<void, Error>,
) {
  const host = yield* storage;
  const wanted = Effect.gen(function* () {
    if (host !== (yield* storage) || host.generation !== since || getOtterUser()?.id !== owner)
      return yield* new ProviderSignedOut({ message: "Sign in to Otter to use Otter Drive." });
  });
  yield* Semaphore.withPermit(
    host.lock,
    wanted.pipe(Effect.andThen(operation), Effect.andThen(wanted)),
  );
});

const later = (work: Effect.Effect<void, Error>) => commitLater(Effect.ignore(work));

export const saveList = Effect.fnUntraced(function* (user: string, key: string, data: unknown) {
  yield* later(
    write(
      user,
      yield* keeping,
      Effect.gen(function* () {
        const path = yield* listPath(user, key);
        const files = yield* Files;
        const at = yield* Clock.currentTimeMillis;
        yield* files.write(path, JSON.stringify({ at, data }));
      }),
    ),
  );
});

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
        const files = yield* Files;
        yield* files.write(path, bytes);
        yield* prune(DOCUMENTS);
      }),
    ),
  );

/** A version's file kept whole, for the app to draw from where it is (an image, a PDF). */
export const keptFile = Effect.fnUntraced(function* (kept: Kept) {
  const name = `${yield* keyOf(kept)}.`;
  const storage = yield* Files;
  const files = yield* storage.list(FILES).pipe(Effect.catch(() => Effect.succeed([])));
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
  const files = yield* Files;
  yield* commit(
    write(
      kept.user,
      since,
      files.write(path, bytes).pipe(Effect.andThen(Effect.ignore(prune(FILES)))),
    ),
  );
  return path;
});

const prune = Effect.fnUntraced(function* (dir: string) {
  const storage = yield* Files;
  const files = yield* storage.list(dir);
  let total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= MAX_DOCUMENTS) return;
  files.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const f of files) {
    if (total <= MAX_DOCUMENTS) break;
    yield* Effect.ignore(storage.remove(`${dir}/${f.name}`));
    total -= f.size;
  }
});

export const forgetAll = Effect.gen(function* () {
  const host = yield* storage;
  host.generation++;
  const files = yield* Files;
  yield* commit(
    Semaphore.withPermit(
      host.lock,
      Effect.forEach(
        [LISTS, DOCUMENTS, FILES],
        (dir) =>
          Effect.gen(function* () {
            const entries = yield* files.list(dir).pipe(Effect.catch(() => Effect.succeed([])));
            yield* Effect.forEach(
              entries,
              (file) => Effect.ignore(files.remove(`${dir}/${file.name}`)),
              { concurrency: 4, discard: true },
            );
          }),
        { discard: true },
      ),
    ),
  );
});
