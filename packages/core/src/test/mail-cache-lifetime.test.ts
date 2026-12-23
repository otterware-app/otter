import { mockHttp } from "@otter/runtime/testing";
import { answering, gate } from "@otter/runtime/testing";
import { DatabaseSync } from "node:sqlite";
import type { MessageDetail } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  aliasScope,
  followAliasMailApart,
  resolveMailbox,
  restScope,
} from "@otter/extension-mail/core/accounts/alias-mailboxes";
import { searchMail } from "@otter/extension-mail/core/operations/search";
import { closeMailbox, closeMailboxes } from "@otter/runtime/connections/session";
import {
  forgetDeletions,
  recordDeleted,
  wasMessageDeleted,
} from "@otter/extension-mail/core/storage/deletions";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import {
  forgetPendingLabels,
  hasPendingLabelWrites,
  trackLabelWrite,
  withPendingLabelIds,
} from "@otter/extension-mail/core/storage/pending-label-writes";
import {
  pageWithLiveFill,
  reconcileUnread,
  stopPaging,
} from "@otter/extension-mail/core/sync/live-paging";
import {
  getUnsubscribe,
  isUnsubscribed,
  unsubscribe,
} from "@otter/extension-mail/core/unsubscribe";
import { turnedOffMailboxes, updateVisibility } from "@otter/extension-mail/core/visibility";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";

import { mailProvider } from "./mail-provider.ts";

const id = "me@example.test";
const alias = "work@example.test";
const account = {
  id,
  email: id,
  name: "Me",
  sendAs: [alias],
  aliasMailboxes: [{ address: alias }],
};
const message: MessageDetail = {
  id: "same",
  threadId: "thread",
  fromName: "Team",
  fromEmail: "team@example.test",
  to: id,
  subject: "Previous mailbox",
  snippet: "",
  date: 1,
  unread: true,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
  bodyHtml: null,
  bodyText: "",
  attachments: [],
};
const { getAccount, listAccounts, headers, sendRaw, listIds, getSummaries, search } = vi.hoisted(
  () => ({
    getAccount: vi.fn(),
    listAccounts: vi.fn(),
    headers: vi.fn(),
    sendRaw: vi.fn(),
    listIds: vi.fn(),
    getSummaries: vi.fn(),
    search: vi.fn(),
  }),
);
vi.mock("@otter/runtime/connections/account-store", () => ({
  grantsService: () => true,
  getAccount: answering(getAccount),
  listAccounts: answering(listAccounts),
  maillessAccounts: () => [],
  assertMailboxActive: () => {},
}));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () =>
    mailProvider({ getUnsubscribeHeaders: headers, sendRaw, getSummaries, search }),
  findProvider: () => mailProvider({ listIds, getSummaries }),
  isSignedIn: () => true,
}));

const databases: DatabaseSync[] = [];
function open() {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  setTestHost({
    database: () => database,
    log: vi.fn(),
    broadcast: vi.fn(),
  } as unknown as Platform);
}

const fetch = vi.fn<typeof globalThis.fetch>();
beforeEach(() => {
  open();
  vi.resetAllMocks();
  mockHttp(fetch.mockReset().mockRejectedValue(new Error("Unexpected request")));
  getAccount.mockResolvedValue(account);
  listAccounts.mockResolvedValue([account]);
  listIds.mockResolvedValue({ ids: [message.id] });
  getSummaries.mockResolvedValue([message]);
  search.mockResolvedValue({ refs: [message], resultSizeEstimate: 1 });
});

afterEach(async () => {
  stopPaging();
  forgetPendingLabels();
  forgetDeletions();
  updateVisibility(undefined);
  followAliasMailApart(undefined);
  await Effect.runPromise(closeMailboxes);
  vi.unstubAllGlobals();
  for (const database of databases.splice(0)) database.close();
});

it("starts a new backend without the previous mailbox and alias visibility choices", async () => {
  followAliasMailApart(JSON.stringify([id]));
  updateVisibility(JSON.stringify({ off: ["other"] }));
  expect(await Effect.runPromise(restScope(id))).toMatchObject({ aliases: [alias] });
  open();
  expect([...turnedOffMailboxes()]).toEqual([]);
  expect(await Effect.runPromise(restScope(id))).toBeUndefined();
});

it("does not return an old alias scope after a mailbox is replaced mid-read", async () => {
  const release = gate();
  getAccount.mockImplementationOnce(async () => {
    await release.promise;
    return account;
  });
  const result = Effect.runPromise(aliasScope(id, alias));
  await Effect.runPromise(closeMailbox(id));
  release.resolve();
  await expect(result).rejects.toThrow();
});

it("does not combine an old account list with a new backend's alias settings", async () => {
  const release = gate();
  listAccounts.mockImplementationOnce(async () => {
    await release.promise;
    return [account];
  });
  const result = Effect.runPromise(resolveMailbox(id));
  open();
  release.resolve();
  await expect(result).rejects.toThrow();
});

for (const mode of ["backend", "mailbox"]) {
  const replace = async () => {
    if (mode === "backend") open();
    else await Effect.runPromise(closeMailbox(id));
  };

  it("isolates pending labels and deletion records after replacing the " + mode, async () => {
    const old = Effect.runSync(trackLabelWrite(id, [message.id], [], ["INBOX"]));
    recordDeleted(id, [message.id]);
    expect(hasPendingLabelWrites(id)).toBe(true);
    expect(wasMessageDeleted(id, message.id)).toBe(true);
    await replace();
    expect(hasPendingLabelWrites(id)).toBe(false);
    expect(wasMessageDeleted(id, message.id)).toBe(false);
    Effect.runSync(trackLabelWrite(id, [message.id], ["STARRED"], []));
    old.dropped();
    expect(withPendingLabelIds(id, message.id, ["INBOX"])).toEqual(["INBOX", "STARRED"]);
  });

  it("does not reuse unsubscribe links after replacing the " + mode, async () => {
    headers
      .mockResolvedValueOnce({ listUnsubscribe: "<https://first.example.test/out>" })
      .mockResolvedValueOnce({ listUnsubscribe: "<https://second.example.test/out>" });
    expect((await Effect.runPromise(getUnsubscribe(id, mode)))?.target).toBe("first.example.test");
    await Effect.runPromise(getUnsubscribe(id, mode));
    expect(headers).toHaveBeenCalledOnce();
    await replace();
    expect((await Effect.runPromise(getUnsubscribe(id, mode)))?.target).toBe("second.example.test");
  });
}

it("does not let a delayed unsubscribe header replace the new mailbox's cached link", async () => {
  const release = gate();
  headers
    .mockImplementationOnce(async () => {
      await release.promise;
      return { listUnsubscribe: "<https://first.example.test/out>" };
    })
    .mockResolvedValueOnce({ listUnsubscribe: "<https://second.example.test/out>" });
  const previous = Effect.runPromise(getUnsubscribe(id, message.id));
  await Effect.runPromise(closeMailbox(id));
  const next = await Effect.runPromise(getUnsubscribe(id, message.id));
  release.resolve();
  await expect(previous).rejects.toThrow();
  expect(next?.target).toBe("second.example.test");
  expect(await Effect.runPromise(getUnsubscribe(id, message.id))).toEqual(next);
  expect(headers).toHaveBeenCalledTimes(2);
});

it.each([204, 405])(
  "records a successful unsubscribe in the active mailbox (%s)",
  async (status) => {
    await Effect.runPromise(store.upsertMessageDetail(id, message));
    headers.mockResolvedValueOnce({
      listUnsubscribe: "<https://sender.example.test/out>, <mailto:leave@example.test>",
      oneClick: true,
    });
    fetch.mockResolvedValueOnce(new Response(null, { status }));
    expect(await Effect.runPromise(unsubscribe(id, message.id))).toEqual({ done: true });
    expect(sendRaw).toHaveBeenCalledTimes(status === 204 ? 0 : 1);
    expect(await Effect.runPromise(isUnsubscribed(id, message.fromEmail))).toBe(true);
  },
);

it.each([204, 405])(
  "does not mark an unsubscribe or try mailto after a late one-click reply (%s)",
  async (status) => {
    const started = gate(),
      release = gate();
    headers.mockResolvedValueOnce({
      listUnsubscribe: "<https://sender.example.test/out>, <mailto:leave@example.test>",
      oneClick: true,
    });
    fetch.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return new Response(null, { status });
    });
    const result = Effect.runPromise(unsubscribe(id, message.id));
    await started.promise;
    open();
    await Effect.runPromise(store.upsertMessageDetail(id, message));
    release.resolve();
    await expect(result).rejects.toThrow();
    expect(sendRaw).not.toHaveBeenCalled();
    expect(await Effect.runPromise(isUnsubscribed(id, message.fromEmail))).toBe(false);
  },
);

it("never sends mailto with a new mailbox's credentials after a delayed account lookup", async () => {
  const started = gate(),
    release = gate();
  headers.mockResolvedValueOnce({ listUnsubscribe: "<mailto:leave@example.test>" });
  getAccount.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return account;
  });
  const result = Effect.runPromise(unsubscribe(id, "delayed"));
  await started.promise;
  await Effect.runPromise(closeMailbox(id));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(sendRaw).not.toHaveBeenCalled();
});

it("does not submit mailto when the mailbox is no longer configured", async () => {
  headers.mockResolvedValueOnce({ listUnsubscribe: "<mailto:leave@example.test>" });
  getAccount.mockResolvedValueOnce(null);
  await expect(Effect.runPromise(unsubscribe(id, message.id))).rejects.toThrow("no longer exists");
  expect(sendRaw).not.toHaveBeenCalled();
});

it("does not write or reread a replacement backend's database when a live page resolves", async () => {
  const started = gate(),
    release = gate();
  getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message];
  });
  const read = vi.fn(() => store.getThreadsPage(id, "INBOX", 0, 50));
  const page = () =>
    Effect.runPromise(pageWithLiveFill([{ accountId: id, labelId: "INBOX" }], 50, read));
  const result = page();
  await started.promise;
  open();
  release.resolve();
  expect(await result).toEqual({ messages: [], more: false });
  expect(read).toHaveBeenCalledOnce();
  expect(await Effect.runPromise(store.getMessageLabelIds(id, message.id))).toBeNull();
  listIds.mockResolvedValueOnce({ ids: [] });
  expect(await page()).toEqual({ messages: [], more: false });
  expect(listIds).toHaveBeenCalledTimes(2);
});

it("never loads stale search hits with a replacement mailbox's credentials", async () => {
  const started = gate(),
    release = gate();
  search.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { refs: [message], resultSizeEstimate: 1 };
  });
  const result = Effect.runPromise(searchMail("Previous", [id]));
  await started.promise;
  await Effect.runPromise(closeMailbox(id));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(getSummaries).not.toHaveBeenCalled();
});

it("drops a stale search page before it can populate a new backend's cache", async () => {
  const started = gate(),
    release = gate();
  getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message];
  });
  const result = Effect.runPromise(searchMail("Previous", [id]));
  await started.promise;
  open();
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(await Effect.runPromise(store.getMessageLabelIds(id, message.id))).toBeNull();
});

it("does not retry a failed remote search in a new backend's local index", async () => {
  const started = gate(),
    release = gate();
  search.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new Error("network unavailable");
  });
  const result = Effect.runPromise(searchMail("Previous", [id]));
  await started.promise;
  open();
  await Effect.runPromise(store.upsertMessages(id, [message]));
  release.resolve();
  await expect(result).rejects.toThrow("sync cancelled");
});

it("does not overwrite a newer copy from sync with a late search summary", async () => {
  const started = gate(),
    release = gate();
  getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [message];
  });
  const result = Effect.runPromise(searchMail("Previous", [id]));
  await started.promise;
  await Effect.runPromise(store.upsertMessages(id, [{ ...message, subject: "Newer" }]));
  release.resolve();
  expect((await result).messages).toMatchObject([{ subject: "Newer" }]);
});

it("keeps live results if a different mailbox is removed after returning its rows", async () => {
  const other = "other@example.test";
  const started = gate(),
    release = gate();
  await Effect.runPromise(store.upsertMessages(id, [message]));
  search.mockImplementation(async (accountId: string) => {
    if (accountId === other) {
      started.resolve();
      await release.promise;
    }
    return { refs: [message], resultSizeEstimate: 1 };
  });
  const result = Effect.runPromise(searchMail("Previous", [id, other]));
  await started.promise;
  await Effect.runPromise(Effect.yieldNow);
  await Effect.runPromise(closeMailbox(id));
  release.resolve();
  expect(await result).toMatchObject({
    messages: [{ accountId: other }],
    estimate: 1,
    failed: [id],
  });
});

it("discards a late unread reconciliation without consuming the new mailbox's cooldown", async () => {
  const started = gate(),
    release = gate();
  await Effect.runPromise(
    store.upsertLabels(id, [{ id: "INBOX", name: "Inbox", type: "system", unread: 2 }]),
  );
  listIds.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { ids: [message.id] };
  });
  await Effect.runPromise(reconcileUnread(id, "INBOX"));
  await started.promise;
  await Effect.runPromise(closeMailbox(id));
  release.resolve();
  await Effect.runPromise(Effect.yieldNow);
  expect(getSummaries).not.toHaveBeenCalled();
  await Effect.runPromise(reconcileUnread(id, "INBOX"));
  await Effect.runPromise(Effect.yieldNow);
  expect(listIds).toHaveBeenCalledTimes(2);
});
