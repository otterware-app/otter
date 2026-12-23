import { ProviderNotFound } from "@otter/contracts/failures";
import { attempt } from "@otter/runtime/effects";
import { type Promised, gate } from "@otter/runtime/testing";
import { mailProvider } from "./mail-provider.ts";
import { DatabaseSync } from "node:sqlite";
import type { MessageDetail } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { reading } from "@otter/extension-mail/core/operations/reading";
import type { MailProvider } from "@otter/extension-mail/core/providers/provider";
import { getAttachmentBytes } from "@otter/extension-mail/core/storage/attachment-cache";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import {
  forgetAccount,
  getSyncStatus,
  openMailSync,
  syncAccount,
} from "@otter/extension-mail/core/sync/mail-sync";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";

const accountId = "me@example.test";
const detail: MessageDetail = {
  id: "message",
  threadId: "thread",
  fromName: "Team",
  fromEmail: "team@example.test",
  to: accountId,
  subject: "Previous mailbox",
  snippet: "",
  date: 10000,
  unread: true,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
  bodyHtml: null,
  bodyText: "Previous message",
  attachments: [],
};
const fresh = { ...detail, subject: "New mailbox", bodyText: "New message" };
let signal: AbortSignal | undefined;
const provider = {
  kind: "gmail",
  fetchAttachment: vi.fn<Promised<MailProvider["fetchAttachment"]>>(),
  getMessage: vi.fn<Promised<MailProvider["getMessage"]>>(),
  getThread: vi.fn<Promised<NonNullable<MailProvider["getThread"]>>>(),
  sync: vi.fn<Promised<MailProvider["sync"]>>(),
};

vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => {
    const current = mailProvider(provider);
    return {
      ...current,
      getMessage: (...args: Parameters<typeof current.getMessage>) =>
        attempt((active) => {
          signal = active;
          return provider.getMessage(...args);
        }),
    };
  },
  findProvider: () => mailProvider(provider),
  isSignedIn: () => true,
}));

const files = { read: vi.fn<() => Promise<Uint8Array | null>>(), write: vi.fn() };
let database: DatabaseSync;
let shutdown: () => Promise<void>;

beforeEach(() => {
  signal = undefined;
  database = new DatabaseSync(":memory:");
  files.read.mockReset().mockResolvedValue(null);
  files.write.mockReset();
  provider.fetchAttachment.mockReset();
  setTestHost({
    files,
    database: () => database,
    log: vi.fn(),
    setUnreadCount: vi.fn(),
    broadcast: vi.fn(),
    offlineDownloads: true,
  } as unknown as Platform);
  provider.getMessage.mockReset().mockResolvedValue(fresh);
  provider.getThread.mockReset();
  provider.sync.mockReset().mockResolvedValue(undefined);
  const close = openMailSync();
  shutdown = () => Effect.runPromise(close);
});

afterEach(async () => {
  await shutdown();
  database.close();
});

const read = (prefetch = false) =>
  Effect.runPromise(reading.getMessage({ accountId, messageId: detail.id, prefetch }));

it.each([false, true])(
  "never joins the previous mailbox's read (prefetch=%s)",
  async (prefetch) => {
    const started = gate(),
      release = gate();
    provider.getMessage.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return detail;
    });
    const first = read(prefetch);
    await started.promise;
    await Effect.runPromise(forgetAccount(accountId));
    const next = read(prefetch);
    release.resolve();
    expect(await first).toBeNull();
    expect(await next).toEqual(fresh);
    expect((await Effect.runPromise(store.getMessageDetail(accountId, detail.id)))?.bodyText).toBe(
      fresh.bodyText,
    );
  },
);

it("aborts pending message requests before shutdown, even if a provider ignores its signal", async () => {
  const started = gate(),
    release = gate();
  provider.getMessage.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return detail;
  });
  const first = read();
  await started.promise;
  await shutdown();
  const aborted = signal?.aborted;
  release.resolve();
  const result = await first;
  expect(aborted).toBe(true);
  expect(result).toBeNull();
  expect(await Effect.runPromise(store.getMessageDetail(accountId, detail.id))).toBeNull();
});

it("drops an old thread hydration before it can overwrite new mail or trigger a sync", async () => {
  const started = gate(),
    release = gate();
  provider.getThread.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [detail];
  });
  const request = Effect.runPromise(
    reading.getThread({ accountId, threadId: detail.threadId, hydrate: true }),
  );
  await started.promise;
  await Effect.runPromise(forgetAccount(accountId));
  await Effect.runPromise(store.upsertMessageDetail(accountId, fresh));
  release.resolve();
  expect(await request).toEqual([]);
  expect((await Effect.runPromise(store.getMessageDetail(accountId, detail.id)))?.bodyText).toBe(
    fresh.bodyText,
  );
  expect(provider.sync).not.toHaveBeenCalled();
});

it("lets a reconnected mailbox sync immediately and ignores a late failure of its predecessor", async () => {
  const started = gate(),
    release = gate();
  provider.sync.mockImplementationOnce(async (_account, ctx) => {
    started.resolve();
    await release.promise;
    ctx.update({ synced: 99 });
    throw new Error("old connection failed");
  });
  await Effect.runPromise(syncAccount(accountId, { force: true }));
  await started.promise;
  await Effect.runPromise(forgetAccount(accountId));
  await Effect.runPromise(syncAccount(accountId, { force: true }));
  await Effect.runPromise(Effect.yieldNow);
  const calls = provider.sync.mock.calls.length;
  release.resolve();
  await Effect.runPromise(Effect.yieldNow);
  expect(calls).toBe(2);
  expect(await Effect.runPromise(getSyncStatus(accountId))).toMatchObject({
    synced: 0,
    error: null,
    syncing: false,
  });
});

it("a late not-found from the offline download cannot delete a replacement's message", async () => {
  const started = gate(),
    release = gate();
  await Effect.runPromise(store.upsertMessages(accountId, [detail]));
  provider.getMessage.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new ProviderNotFound({ message: "gone" });
  });
  await Effect.runPromise(syncAccount(accountId, { force: true }));
  await started.promise;
  await Effect.runPromise(forgetAccount(accountId));
  await Effect.runPromise(store.removeAccountData(accountId));
  await Effect.runPromise(store.upsertMessageDetail(accountId, fresh));
  await Effect.runPromise(syncAccount(accountId, { force: true }));
  release.resolve();
  await Effect.runPromise(Effect.yieldNow);
  expect((await Effect.runPromise(store.getMessageDetail(accountId, detail.id)))?.bodyText).toBe(
    fresh.bodyText,
  );
});

it("drops a download before caching or returning bytes from a removed account", async () => {
  const started = gate(),
    release = gate();
  provider.fetchAttachment.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return Uint8Array.of(42);
  });
  const result = Effect.runPromise(getAttachmentBytes(accountId, detail.id, "a"));
  await started.promise;
  await Effect.runPromise(forgetAccount(accountId));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(files.write).not.toHaveBeenCalled();
});

it("doesn't restart a delayed cache miss in a replacement mailbox", async () => {
  const started = gate(),
    release = gate();
  files.read.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return null;
  });
  const result = Effect.runPromise(getAttachmentBytes(accountId, detail.id, "a"));
  await started.promise;
  await Effect.runPromise(forgetAccount(accountId));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(provider.fetchAttachment).not.toHaveBeenCalled();
});

it("clears only the removed mailbox's sync cursors, watches and attachment fingerprints", async () => {
  const keys = [
    "googleCalendarChannels",
    "outlookMailbox",
    "outlookDelta",
    "outlookPeeked",
    "outlookSubscription",
    "outlookCalendarSubscription",
  ].map((kind) => kind + ":" + accountId);
  keys.push("outlookDraftAttachments:" + accountId + ":draft");
  const other = "outlookDraftAttachments:other@example.test:draft";
  for (const key of [...keys, other]) await Effect.runPromise(store.setKv(key, "cached"));
  await Effect.runPromise(store.removeAccountData(accountId));
  for (const key of keys) expect(await Effect.runPromise(store.getKv(key))).toBeNull();
  expect(await Effect.runPromise(store.getKv(other))).toBe("cached");
});

it("removes invitation links for the literal source or destination only", async () => {
  const removed = "mail_%@example.test";
  const sibling = "mailXYZ@example.test";
  const link = (accountId: string) =>
    JSON.stringify({
      accountId,
      eventId: "event",
      htmlLink: "https://calendar.example.test/event",
    });
  const source = "invite-added:" + removed + ":uid:part";
  const target = "invite-added:" + sibling + ":uid:part";
  const keep = "invite-added:" + sibling + ":keep";
  const malformed = "invite-added:" + sibling + ":malformed";
  const partial = "invite-added:" + removed + ".org:uid";
  await Effect.runPromise(store.setKv(source, link(sibling)));
  await Effect.runPromise(store.setKv(target, link(removed)));
  await Effect.runPromise(store.setKv(keep, link(sibling)));
  await Effect.runPromise(store.setKv(partial, link(sibling)));
  await Effect.runPromise(store.setKv(malformed, "{"));
  await Effect.runPromise(store.setKv("other", link(removed)));
  await Effect.runPromise(store.removeAccountData(removed));
  expect(await Effect.runPromise(store.getKv(source))).toBeNull();
  expect(await Effect.runPromise(store.getKv(target))).toBeNull();
  expect(await Effect.runPromise(store.getKv(keep))).toBe(link(sibling));
  expect(await Effect.runPromise(store.getKv(partial))).toBe(link(sibling));
  expect(await Effect.runPromise(store.getKv(malformed))).toBe("{");
  expect(await Effect.runPromise(store.getKv("other"))).toBe(link(removed));
});
