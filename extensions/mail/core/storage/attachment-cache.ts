import * as Effect from "effect/Effect";
import { captureBackend } from "@otter/runtime/cache";
import { sha256Hex, toBase64 } from "@otter/shared/bytes";
import { platform } from "@otter/runtime/platform";
import { mailActivity } from "../activity.ts";
import { providerFor } from "../providers/index.ts";
import { getDb } from "./database.ts";
import { getStoredDraftRevision } from "./reading.ts";
import { getKv, setKv } from "@otter/runtime/connections/state";

const DIR = "attachment-cache";
const MAX_CACHE_BYTES = 512 * 1024 * 1024;

const PREFIX = "attachmentCache:";

// Provider ids can be reused after a reconnect. Removing the mailbox drops its cache
// id in the same SQLite transaction as the messages, even if a download is in flight.
function cacheId(accountId: string): string {
  const key = PREFIX + accountId;
  const stored = getKv(key);
  if (stored && /^[a-f0-9-]{36}$/.test(stored)) return stored;
  const id = crypto.randomUUID();
  setKv(key, id);
  return id;
}

async function pathFor(accountId: string, messageId: string, attachmentId: string) {
  try {
    const id = cacheId(accountId);
    const revision = getStoredDraftRevision(accountId, messageId);
    const hash = await sha256Hex(JSON.stringify([messageId, attachmentId, revision]));
    return `${DIR}/${id}_${hash}`;
  } catch {
    return null;
  }
}

async function readAttachment(accountId: string, messageId: string, attachmentId: string) {
  const owner = mailActivity(accountId);
  const { files } = platform();
  const path = await pathFor(accountId, messageId, attachmentId);
  owner.assertActive();
  let cached: Uint8Array | null = null;
  try {
    if (path) cached = await files.read(path);
  } catch {
    /* Cache lookup is best-effort. */
  }
  owner.assertActive();
  return { owner, files, path, cached };
}

export async function hasCachedAttachment(
  accountId: string,
  messageId: string,
  attachmentId: string,
): Promise<boolean> {
  const { cached } = await readAttachment(accountId, messageId, attachmentId);
  return cached !== null;
}

export async function getAttachmentBytes(
  accountId: string,
  messageId: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const { owner, files, path, cached } = await readAttachment(accountId, messageId, attachmentId);
  owner.assertActive();
  if (cached) return cached;
  const bytes = await providerFor(accountId).fetchAttachment(accountId, messageId, attachmentId);
  owner.assertActive();
  try {
    if (path) await files.write(path, bytes);
  } catch {
    /* Cache writes are best-effort. */
  }
  owner.assertActive();
  return bytes;
}

export async function getAttachmentData(
  accountId: string,
  messageId: string,
  attachmentId: string,
): Promise<{ base64: string; size: number }> {
  const bytes = await getAttachmentBytes(accountId, messageId, attachmentId);
  return { base64: toBase64(bytes), size: bytes.length };
}

export async function saveAttachment(
  accountId: string,
  messageId: string,
  attachmentId: string,
  filename: string,
  files = platform().userFiles,
): Promise<{ saved: boolean }> {
  const bytes = await getAttachmentBytes(accountId, messageId, attachmentId);
  return { saved: await files.save(filename, bytes) };
}

export async function pruneAttachmentCache(): Promise<void> {
  try {
    const current = captureBackend();
    const storage = platform().files;
    const files = await storage.list(DIR);
    if (!current() || !files.length) return;
    const rows = getDb().prepare("SELECT value FROM kv WHERE instr(key, ?) = 1").all(PREFIX);
    const active = new Set(rows.map((row) => row.value));
    files.sort((a, b) => b.modifiedAt - a.modifiedAt);
    let remaining = MAX_CACHE_BYTES;
    const stale = files.filter(({ name, size }) => {
      if (!active.has(name.split("_", 1)[0]) || size > remaining) return true;
      remaining -= size;
      return false;
    });
    await Effect.runPromise(
      Effect.forEach(
        stale,
        ({ name }) =>
          Effect.promise(async () => {
            if (current()) await storage.remove(DIR + "/" + name).catch(() => {});
          }),
        { concurrency: 4, discard: true },
      ),
    );
  } catch {
    // best-effort
  }
}
