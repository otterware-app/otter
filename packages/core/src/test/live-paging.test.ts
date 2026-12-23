import { mailProvider } from "./mail-provider.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import {
  forgetLiveCursors,
  pageWithLiveFill,
  reconcileUnread,
  stopPaging,
} from "@otter/extension-mail/core/sync/live-paging";
import { testClock, gate } from "@otter/runtime/testing";

const { listIds, getSummaries } = vi.hoisted(() => ({
  listIds: vi.fn<() => Promise<{ ids: string[]; nextPageToken?: string }>>(),
  getSummaries: vi.fn<() => Promise<MessageSummary[]>>(),
}));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  findProvider: () => mailProvider({ listIds, getSummaries }),
  isSignedIn: () => true,
}));

let database: DatabaseSync;
const accountId = "me@example.test";
const labelId = "INBOX";
const row: MessageSummary = {
  id: "id",
  threadId: "id",
  subject: "First",
  date: 10000,
  fromName: "Team",
  fromEmail: "team@example.test",
  to: accountId,
  snippet: "",
  labelIds: [labelId],
  unread: true,
  starred: false,
  hasAttachments: false,
};

let timer: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  timer = await testClock();
  database = new DatabaseSync(":memory:");
  setTestHost({
    database: () => database,
    log: vi.fn(),
    broadcast: vi.fn(),
  } as unknown as Platform);
  listIds.mockReset().mockResolvedValue({ ids: [row.id] });
  getSummaries.mockReset().mockResolvedValue([row]);
});

afterEach(async () => {
  stopPaging();
  database.close();
  await timer.close();
});

const read = () => store.getThreadsPage(accountId, labelId, 0, 50);
const page = () => timer.run(pageWithLiveFill([{ accountId, labelId }], 50, read));

it("lets a second reader join a fill after the first reader's deadline", async () => {
  const waiting = gate();
  listIds.mockImplementationOnce(async () => {
    await waiting.promise;
    return { ids: [row.id] };
  });
  const first = page();
  await timer.adjust(2501);
  expect(await first).toEqual({ messages: [], more: true });
  const next = page();
  waiting.resolve();
  await timer.adjust(5);
  expect(await next).toMatchObject({ messages: [{ id: row.id }], more: false });
  expect(listIds).toHaveBeenCalledOnce();
});

it("keeps a concurrent sync's newer copy when the slow page arrives", async () => {
  const started = gate(),
    release = gate();
  getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [row];
  });
  const active = page();
  await started.promise;
  await timer.run(store.upsertMessages(accountId, [{ ...row, subject: "Newer" }]));
  release.resolve();
  expect(await active).toMatchObject({ messages: [{ subject: "Newer" }] });
});

it("drops a removed mailbox's fill and keeps the replacement's cursor independent", async () => {
  const started = gate(),
    release = gate();
  getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [row];
  });
  const active = page();
  await started.promise;
  forgetLiveCursors(accountId);
  await active;
  listIds.mockResolvedValueOnce({ ids: [] });
  expect(await page()).toEqual({ messages: [], more: false });
  release.resolve();
  await timer.run(Effect.yieldNow);
  expect((await timer.run(read())).messages).toEqual([]);
});

it("cancels the unread correction before shutdown and does no late SQLite writes", async () => {
  const started = gate(),
    release = gate();
  await timer.run(
    store.upsertLabels(accountId, [{ id: labelId, name: labelId, type: "system", unread: 2 }]),
  );
  listIds.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { ids: [row.id] };
  });
  await timer.run(reconcileUnread(accountId, labelId));
  await timer.run(reconcileUnread(accountId, labelId));
  await started.promise;
  stopPaging();
  release.resolve();
  await timer.run(Effect.yieldNow);
  expect(listIds).toHaveBeenCalledOnce();
  expect(getSummaries).not.toHaveBeenCalled();
  expect((await timer.run(read())).messages).toEqual([]);
});

it("stops a provider repeating its page token and leaves a failed request retryable", async () => {
  listIds
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ ids: [], nextPageToken: "again" });
  expect(await page()).toEqual({ messages: [], more: true });
  expect(await page()).toEqual({ messages: [], more: false });
  expect(listIds).toHaveBeenCalledTimes(3);
});
