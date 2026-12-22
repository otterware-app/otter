import { undisturbed } from "@otter/runtime/sql-client";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { captureBackend } from "@otter/runtime/cache";
import { attempt, evaluate } from "@otter/runtime/effects";
import { sha256Hex, toBase64 } from "@otter/shared/bytes";
import { platform, type Platform } from "@otter/runtime/platform";
import { mailActivity } from "../activity.ts";
import { providerFor } from "../providers/index.ts";
import { getDb } from "./database.ts";
import { getStoredDraftRevision } from "./reading.ts";
import { getKv, setKv } from "@otter/runtime/connections/state";

const readCache = S.decodeUnknownEffect(S.Array(S.Struct({ value: S.NullOr(S.String) })));

const DIR = "attachment-cache";
const MAX_CACHE_BYTES = 512 * 1024 * 1024;

const PREFIX = "attachmentCache:";

// Provider ids can be reused after a reconnect. Removing the mailbox drops its cache
// id in the same SQLite transaction as the messages, even if a download is in flight.
const cacheId = Effect.fnUntraced(function* (accountId: string) {
  const key = PREFIX + accountId;
  const stored = yield* getKv(key);
  if (stored && /^[a-f0-9-]{36}$/.test(stored)) return stored;
  const id = crypto.randomUUID();
  yield* setKv(key, id);
  return id;
}, undisturbed);

const pathFor = (accountId: string, messageId: string, attachmentId: string) =>
  Effect.gen(function* () {
    const [id, revision] = yield* undisturbed(
      Effect.all([cacheId(accountId), getStoredDraftRevision(accountId, messageId)]),
    );
    const hash = yield* sha256Hex(JSON.stringify([messageId, attachmentId, revision]));
    return `${DIR}/${id}_${hash}`;
  }).pipe(Effect.orElseSucceed(() => null));

/** The cache is best-effort: a file it can't read or write is one it doesn't have. */
const readAttachment = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  attachmentId: string,
) {
  const assertActive = evaluate(mailActivity(accountId).assertActive);
  const { files } = platform();
  const path = yield* pathFor(accountId, messageId, attachmentId);
  yield* assertActive;
  const cached = path
    ? yield* attempt(() => files.read(path)).pipe(Effect.orElseSucceed(() => null))
    : null;
  yield* assertActive;
  return { assertActive, files, path, cached };
});

export const hasCachedAttachment = (accountId: string, messageId: string, attachmentId: string) =>
  Effect.map(readAttachment(accountId, messageId, attachmentId), ({ cached }) => cached !== null);

export const getAttachmentBytes = Effect.fn("Mail.attachmentBytes")(function* (
  accountId: string,
  messageId: string,
  attachmentId: string,
) {
  const found = yield* readAttachment(accountId, messageId, attachmentId);
  if (found.cached) return found.cached;
  const { assertActive, files, path } = found;
  const provider = yield* evaluate(() => providerFor(accountId));
  const bytes = yield* provider.fetchAttachment(accountId, messageId, attachmentId);
  yield* assertActive;
  if (path) yield* Effect.ignore(attempt(() => files.write(path, bytes)));
  yield* assertActive;
  return bytes;
});

export const getAttachmentData = (accountId: string, messageId: string, attachmentId: string) =>
  Effect.map(getAttachmentBytes(accountId, messageId, attachmentId), (bytes) => ({
    base64: toBase64(bytes),
    size: bytes.length,
  }));

export const saveAttachment = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  attachmentId: string,
  filename: string,
  files: Platform["userFiles"] = platform().userFiles,
) {
  const bytes = yield* getAttachmentBytes(accountId, messageId, attachmentId);
  return { saved: yield* attempt(() => files.save(filename, bytes)) };
});

export const pruneAttachmentCache = Effect.gen(function* () {
  const current = captureBackend();
  const storage = platform().files;
  const files = yield* attempt(() => storage.list(DIR));
  if (!current() || !files.length) return;
  const rows = yield* readCache(
    yield* (yield* getDb)`SELECT value FROM kv WHERE instr(key, ${PREFIX}) = 1`,
  );
  const active = new Set(rows.map((row) => row.value));
  files.sort((a, b) => b.modifiedAt - a.modifiedAt);
  let remaining = MAX_CACHE_BYTES;
  const stale = files.filter(({ name, size }) => {
    if (!active.has(name.split("_", 1)[0]) || size > remaining) return true;
    remaining -= size;
    return false;
  });
  yield* Effect.forEach(
    stale,
    ({ name }) =>
      Effect.suspend(() =>
        current() ? Effect.ignore(attempt(() => storage.remove(DIR + "/" + name))) : Effect.void,
      ),
    { concurrency: 4, discard: true },
  );
}).pipe(Effect.ignoreCause);
