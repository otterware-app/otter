import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  attempt,
  backendCache,
  getOtterUser,
  platform,
  sha256Hex,
  utf8Decode,
  utf8Encode,
} from "@otter/core/extension-kit";

const LISTS = "otter-drive/lists";
const DOCUMENTS = "otter-drive/documents";
const FILES = "otter-drive/files";
const MAX_DOCUMENT = 20 * 1024 * 1024;
const MAX_DOCUMENTS = 500 * 1024 * 1024;

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const bytes = await platform().files.read(path);
    return bytes?.length ? (JSON.parse(utf8Decode(bytes)) as T) : null;
  } catch {
    return null;
  }
}

/** A list's file: by the Otter account too, so another account's never shows. */
const listPath = async (user: string, key: string) =>
  `${LISTS}/${await sha256Hex(`${user}\n${key}`)}.json`;

export async function savedList<T>(
  user: string,
  key: string,
): Promise<{ at: number; data: T } | null> {
  return readJson(await listPath(user, key));
}

const storage = backendCache(() => ({ lock: Semaphore.makeUnsafe(1), generation: 0 }));
export const keeping = () => storage().generation;

// Deleting an old account's cache waits for writes already handed to the filesystem.
function write(owner: string, since: number, operation: () => Promise<void>) {
  const host = storage();
  return Effect.runPromise(
    Semaphore.withPermit(
      host.lock,
      attempt(async () => {
        if (host !== storage() || host.generation !== since || getOtterUser()?.id !== owner)
          throw new Error("Sign in to Otter to use Otter Drive.");
        await operation();
        if (host !== storage() || host.generation !== since || getOtterUser()?.id !== owner)
          throw new Error("Sign in to Otter to use Otter Drive.");
      }),
    ),
  );
}

export function saveList(user: string, key: string, data: unknown): void {
  void write(user, keeping(), async () => {
    await platform().files.write(
      await listPath(user, key),
      JSON.stringify({ at: Date.now(), data }),
    );
  }).catch(() => {});
}

/**
 * A version kept here, by the account and the folder it was opened in too: another account's is
 * never shown, and one is shown before Drive is asked only while its folder's drive is on.
 */
export type Kept = { user: string; folder: string | undefined; id: string; version: number };

const keyOf = (k: Kept) => sha256Hex(`${k.user}\n${k.folder ?? ""}\n${k.id}\n${k.version}`);

export async function savedDocument<T>(kept: Kept): Promise<T | null> {
  return readJson(`${DOCUMENTS}/${await keyOf(kept)}.json`);
}

export function saveDocument(kept: Kept, preview: unknown, since: number): void {
  void write(kept.user, since, async () => {
    const bytes = utf8Encode(JSON.stringify(preview));
    if (bytes.length > MAX_DOCUMENT) return;
    await platform().files.write(`${DOCUMENTS}/${await keyOf(kept)}.json`, bytes);
    await prune(DOCUMENTS);
  }).catch(() => {});
}

/** A version's file kept whole, for the app to draw from where it is (an image, a PDF). */
export async function keptFile(kept: Kept): Promise<string | null> {
  const name = `${await keyOf(kept)}.`;
  const found = (
    await platform()
      .files.list(FILES)
      .catch(() => [])
  )
    // A write's `.next` is a file not yet whole.
    .find((f) => f.name.startsWith(name) && !f.name.endsWith(".next"));
  return found ? `${FILES}/${found.name}` : null;
}

/** Kept by its extension too: the app's views know a file by it. */
export async function keepFile(
  kept: Kept,
  extension: string,
  bytes: Uint8Array,
  since: number,
): Promise<string> {
  const path = `${FILES}/${await keyOf(kept)}.${extension}`;
  await write(kept.user, since, async () => {
    await platform().files.write(path, bytes);
    await prune(FILES).catch(() => {});
  });
  return path;
}

async function prune(dir: string) {
  const files = await platform().files.list(dir);
  let total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= MAX_DOCUMENTS) return;
  files.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const f of files) {
    if (total <= MAX_DOCUMENTS) break;
    await platform()
      .files.remove(`${dir}/${f.name}`)
      .catch(() => {});
    total -= f.size;
  }
}

export function forgetAll(): Promise<void> {
  const host = storage();
  host.generation++;
  const { files } = platform();
  return Effect.runPromise(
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
}
