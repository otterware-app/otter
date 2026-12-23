import { mailProvider } from "./mail-provider.ts";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { closeMailbox } from "@otter/runtime/connections/session";
import {
  getAttachmentBytes,
  hasCachedAttachment,
  pruneAttachmentCache,
} from "@otter/extension-mail/core/storage/attachment-cache";
import { removeAccountData } from "@otter/extension-mail/core/storage/mail-store";
import { gate } from "@otter/runtime/testing";

const fetchAttachment = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => mailProvider({ fetchAttachment }),
}));

const account = "one@example.test";
const other = "two@example.test";
const contents = new Map<string, Uint8Array>();
const write = vi.fn(async (path: string, value: Uint8Array) => {
  contents.set(path, value);
});
const host = () =>
  setTestHost({
    database: () => database,
    files: {
      read: async (path: string) => contents.get(path) ?? null,
      write,
      list: async () =>
        Array.from(contents, ([path, value]) => ({
          name: path.split("/").pop(),
          size: value.length,
          modifiedAt: 1,
        })),
      remove: async (path: string) => {
        contents.delete(path);
      },
    },
  } as unknown as Platform);

const get = (accountId = account, messageId = "item", partId = "part") =>
  getAttachmentBytes(accountId, messageId, partId);
let database: DatabaseSync;

beforeEach(() => {
  contents.clear();
  database = new DatabaseSync(":memory:");
  fetchAttachment.mockReset().mockResolvedValue(Uint8Array.of(1));
  host();
});
afterEach(() => database.close());

it("retains a mailbox's downloads across restart and forgets only its own bytes on removal", async () => {
  await Effect.runPromise(get());
  await Effect.runPromise(get(other));
  host();
  expect(await Effect.runPromise(get())).toEqual(Uint8Array.of(1));
  expect(fetchAttachment).toHaveBeenCalledTimes(2);
  await Effect.runPromise(closeMailbox(account));
  await Effect.runPromise(removeAccountData(account));
  expect(await Effect.runPromise(hasCachedAttachment(account, "item", "part"))).toBe(false);
  await Effect.runPromise(pruneAttachmentCache);
  expect(contents.size).toBe(1);
  fetchAttachment.mockResolvedValue(Uint8Array.of(2));
  expect(await Effect.runPromise(get())).toEqual(Uint8Array.of(2));
  expect(await Effect.runPromise(get(other))).toEqual(Uint8Array.of(1));
  expect(fetchAttachment).toHaveBeenCalledTimes(3);
});

it("doesn't expose stale bytes if a write finishes after a mailbox is reconnected", async () => {
  const started = gate(),
    release = gate();
  write.mockImplementationOnce(async (path, bytes) => {
    started.resolve();
    await release.promise;
    contents.set(path, bytes);
  });
  const old = Effect.runPromise(get());
  await started.promise;
  await Effect.runPromise(closeMailbox(account));
  await Effect.runPromise(removeAccountData(account));
  fetchAttachment.mockResolvedValue(Uint8Array.of(42));
  expect(await Effect.runPromise(get())).toEqual(Uint8Array.of(42));
  release.resolve();
  await expect(old).rejects.toThrow();
  expect(await Effect.runPromise(get())).toEqual(Uint8Array.of(42));
  await Effect.runPromise(pruneAttachmentCache);
  expect(contents.size).toBe(1);
});

it("keeps delimiters in provider identifiers distinct", async () => {
  await Effect.runPromise(get(account, "a:b", "c"));
  fetchAttachment.mockResolvedValue(Uint8Array.of(2));
  expect(await Effect.runPromise(get(account, "a", "b:c"))).toEqual(Uint8Array.of(2));
});

it("recognizes an empty attachment as a completed download", async () => {
  fetchAttachment.mockResolvedValue(new Uint8Array());
  await Effect.runPromise(get());
  expect(await Effect.runPromise(hasCachedAttachment(account, "item", "part"))).toBe(true);
  expect(await Effect.runPromise(get())).toHaveLength(0);
  expect(fetchAttachment).toHaveBeenCalledOnce();
});
