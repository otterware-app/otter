import { mailProvider } from "./mail-provider.ts";
import * as Effect from "effect/Effect";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { ErrorKind, MailProvider } from "@otter/extension-mail/core/providers/provider";
import type { Promised } from "@otter/runtime/testing";
import type { MessageDetail } from "@otter/contracts/mail-model";

class FakeNotFoundError extends Error {
  readonly kind: ErrorKind = "notFound";
}

class FakeTransientError extends Error {
  readonly kind: ErrorKind = "network";
}

let currentProvider: {
  getThread?: Promised<NonNullable<MailProvider["getThread"]>>;
  getMessage?: Promised<MailProvider["getMessage"]>;

  kind: MailProvider["kind"];
  errorKind: (err: unknown) => ErrorKind | null;
};
let providerKind: MailProvider["kind"] = "gmail";
const syncCalls: Array<{ accountId: string; opts: unknown }> = [];
const forgotten: Array<{ accountId: string; messageId: string }> = [];

vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => mailProvider(currentProvider),
  findProvider: () => mailProvider(currentProvider),
  isSignedIn: () => true,
  capabilitiesOf: () => ({}),
  signedOutMessage: () => "Signed out",
}));

vi.mock("@otter/runtime/connections/account-store", async (original) => ({
  ...(await original<typeof import("@otter/runtime/connections/account-store")>()),
  providerKindOf: () => providerKind,
}));

vi.mock("@otter/extension-mail/core/sync/mail-sync", () => ({
  syncAccount: (accountId: string, opts?: unknown) => {
    syncCalls.push({ accountId, opts });
  },
  forgetMessage: (accountId: string, messageId: string) => {
    forgotten.push({ accountId, messageId });
    return Effect.void;
  },
  forgetAccount: () => {},
  syncAllAccounts: () => Effect.void,
  getSyncStatus: () => ({}),
}));

vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: () => Effect.sync(() => {}),
}));

let database: DatabaseSync;
let mailStore: typeof import("@otter/extension-mail/core/storage/mail-store");
let readThread: (
  params: Parameters<MailOperations["getThread"]>[0],
) => Promise<ReturnType<MailOperations["getThread"]>>;

function detail(
  id: string,
  threadId: string,
  labelIds: string[] = ["INBOX", "UNREAD"],
  date = 1_700_000_000_000,
): MessageDetail {
  return {
    id,
    threadId,
    fromName: "Sender",
    fromEmail: "sender@example.test",
    to: "me@example.test",
    subject: `Subject ${id}`,
    snippet: `Snippet ${id}`,
    date,
    unread: labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    labelIds,
    hasAttachments: false,
    bodyHtml: `<p>Body ${id}</p>`,
    bodyText: `Body ${id}`,
    attachments: [],
  };
}

beforeEach(async () => {
  vi.resetModules();
  syncCalls.length = 0;
  forgotten.length = 0;
  providerKind = "gmail";
  database = new DatabaseSync(":memory:");
  const { setPlatform } = await import("@otter/runtime/platform");
  setPlatform({
    database: () => database as unknown as SqlDatabase,
    broadcast: () => {},
    onResume: () => () => {},
    log: () => {},
  } as unknown as Platform);
  mailStore = await import("@otter/extension-mail/core/storage/mail-store");
  const { reading } = await import("@otter/extension-mail/core/operations/reading");
  readThread = (params) => Effect.runPromise(reading.getThread(params));
  await Effect.runPromise(
    mailStore.upsertLabels("me@example.test", [
      { id: "INBOX", name: "INBOX", type: "system", total: 10, unread: 2 },
      { id: "UNREAD", name: "UNREAD", type: "system", total: 2, unread: 2 },
    ]),
  );
});

afterEach(() => {
  database.close();
});

describe("gmail:getThread hydration", () => {
  it("stays strictly cache-only when hydrate is not requested", async () => {
    const getThread = vi.fn();
    currentProvider = {
      kind: "gmail",
      getThread,
      errorKind: () => null,
    };

    const result = await readThread({
      accountId: "me@example.test",
      threadId: "t-uncached",
    });

    expect(result).toEqual([]);
    expect(getThread).not.toHaveBeenCalled();
    expect(syncCalls).toEqual([]);
  });

  it("hydrates an uncached Gmail thread via provider.getThread and preserves label counts", async () => {
    await Effect.runPromise(mailStore.setSyncState("me@example.test", { fullSyncDone: true }));
    const getThread = vi.fn(async () => [
      detail("m1", "t1", ["INBOX"], 1000),
      detail("m2", "t1", ["INBOX", "UNREAD"], 2000),
    ]);
    currentProvider = {
      kind: "gmail",
      getThread,
      errorKind: () => null,
    };

    const hydrated = (await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
    })) as { id: string }[];

    expect(getThread).toHaveBeenCalledTimes(1);
    expect(hydrated.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(
      (await Effect.runPromise(mailStore.getMessageDetail("me@example.test", "m2")))?.bodyText,
    ).toBe("Body m2");
    expect(
      (await Effect.runPromise(mailStore.getLabels("me@example.test"))).find(
        (l) => l.id === "INBOX",
      ),
    ).toMatchObject({
      total: 12,
      unread: 3,
    });
    expect(syncCalls).toEqual([
      { accountId: "me@example.test", opts: { force: true, trigger: "push" } },
    ]);

    // Subsequent call hits SQLite cache without another provider fetch.
    const cached = (await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
      messageId: "m2",
    })) as { id: string }[];
    expect(cached.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(getThread).toHaveBeenCalledTimes(1);
  });

  it("does not inflate server label counts while initial full sync is incomplete", async () => {
    await Effect.runPromise(mailStore.setSyncState("me@example.test", { fullSyncDone: false }));
    currentProvider = {
      kind: "gmail",
      getThread: vi.fn(async () => [detail("m1", "t1", ["INBOX", "UNREAD"])]),
      errorKind: () => null,
    };

    await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
    });

    expect(
      (await Effect.runPromise(mailStore.getLabels("me@example.test"))).find(
        (l) => l.id === "INBOX",
      ),
    ).toMatchObject({
      total: 10,
      unread: 2,
    });
  });

  it("re-hydrates a cached Gmail thread when a newly notified messageId is not yet cached", async () => {
    await Effect.runPromise(mailStore.setSyncState("me@example.test", { fullSyncDone: true }));
    await Effect.runPromise(
      mailStore.upsertMessageDetail("me@example.test", detail("m1", "t1", ["INBOX"], 1000)),
    );
    const getThread = vi.fn(async () => [
      detail("m1", "t1", ["INBOX"], 1000),
      detail("m2", "t1", ["INBOX", "UNREAD"], 2000),
    ]);
    currentProvider = {
      kind: "gmail",
      getThread,
      errorKind: () => null,
    };

    const rows = (await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
      messageId: "m2",
    })) as { id: string }[];

    expect(getThread).toHaveBeenCalledTimes(1);
    expect(rows.map((m) => m.id)).toEqual(["m1", "m2"]);
    // Only the newly added m2 moves counts; m1 was already cached.
    expect(
      (await Effect.runPromise(mailStore.getLabels("me@example.test"))).find(
        (l) => l.id === "INBOX",
      ),
    ).toMatchObject({
      total: 11,
      unread: 3,
    });
  });

  it("hydrates the full Gmail thread when fullThread is requested after single-message lookup", async () => {
    await Effect.runPromise(mailStore.setSyncState("me@example.test", { fullSyncDone: true }));
    // Single-message notification lookup cached only m2 before ThreadScreen opened.
    await Effect.runPromise(
      mailStore.upsertMessageDetail(
        "me@example.test",
        detail("m2", "t1", ["INBOX", "UNREAD"], 2000),
      ),
    );
    const getThread = vi.fn(async () => [
      detail("m1", "t1", ["INBOX"], 1000),
      detail("m2", "t1", ["INBOX", "UNREAD"], 2000),
    ]);
    currentProvider = {
      kind: "gmail",
      getThread,
      errorKind: () => null,
    };

    const rows = (await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
      fullThread: true,
      messageId: "m2",
    })) as { id: string }[];

    expect(getThread).toHaveBeenCalledTimes(1);
    expect(rows.map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("returns empty array when Gmail reports genuine 404 deletion", async () => {
    currentProvider = {
      kind: "gmail",
      getThread: vi.fn(async () => {
        throw new FakeNotFoundError("404 Not Found");
      }),
      errorKind: (err) => (err instanceof FakeNotFoundError ? err.kind : null),
    };

    const result = await readThread({
      accountId: "me@example.test",
      threadId: "t-deleted",
      hydrate: true,
    });

    expect(result).toEqual([]);
  });

  it("throws transient errors on cache miss instead of reporting unavailable", async () => {
    currentProvider = {
      kind: "gmail",
      getThread: vi.fn(async () => {
        throw new FakeTransientError("Network offline");
      }),
      errorKind: (err) => (err instanceof FakeTransientError ? err.kind : null),
    };

    await expect(
      readThread({
        accountId: "me@example.test",
        threadId: "t-offline",
        hydrate: true,
      }),
    ).rejects.toThrow("Network offline");
  });

  it("returns cached messages if re-hydration for a new reply fails transiently", async () => {
    await Effect.runPromise(
      mailStore.upsertMessageDetail("me@example.test", detail("m1", "t1", ["INBOX"], 1000)),
    );
    currentProvider = {
      kind: "gmail",
      getThread: vi.fn(async () => {
        throw new FakeTransientError("Temporary failure");
      }),
      errorKind: (err) => (err instanceof FakeTransientError ? err.kind : null),
    };

    const rows = (await readThread({
      accountId: "me@example.test",
      threadId: "t1",
      hydrate: true,
      messageId: "m2",
    })) as { id: string }[];

    expect(rows.map((m) => m.id)).toEqual(["m1"]);
    expect(syncCalls).toEqual([
      { accountId: "me@example.test", opts: { force: true, trigger: "push" } },
    ]);
  });

  it("hydrates Outlook/IMAP cache miss via provider.getMessage fallback and kicks off sync", async () => {
    providerKind = "outlook";
    await Effect.runPromise(mailStore.setSyncState("me@example.test", { fullSyncDone: true }));
    const getMessage = vi.fn(async () => detail("msg-outlook", "conv-1", ["INBOX", "UNREAD"]));
    currentProvider = {
      kind: "outlook",
      getMessage,
      errorKind: () => null,
    };

    const rows = (await readThread({
      accountId: "me@example.test",
      threadId: "conv-1",
      hydrate: true,
      messageId: "msg-outlook",
    })) as { id: string; threadId: string }[];

    expect(getMessage).toHaveBeenCalledWith("me@example.test", "msg-outlook");
    expect(rows.map((m) => m.id)).toEqual(["msg-outlook"]);
    expect(
      (await Effect.runPromise(mailStore.getLabels("me@example.test"))).find(
        (l) => l.id === "INBOX",
      ),
    ).toMatchObject({
      total: 11,
      unread: 3,
    });
    expect(syncCalls).toEqual([
      { accountId: "me@example.test", opts: { force: true, trigger: "push" } },
    ]);
  });

  it("forgets and returns empty on genuine 404 during Outlook/IMAP messageId fallback", async () => {
    providerKind = "imap";
    currentProvider = {
      kind: "imap",
      getMessage: vi.fn(async () => {
        throw new FakeNotFoundError("MessageGone");
      }),
      errorKind: (err) => (err instanceof FakeNotFoundError ? err.kind : null),
    };

    const rows = await readThread({
      accountId: "me@example.test",
      threadId: "imap-t1",
      hydrate: true,
      messageId: "100:42:INBOX",
    });

    expect(rows).toEqual([]);
    expect(forgotten).toEqual([{ accountId: "me@example.test", messageId: "100:42:INBOX" }]);
  });

  it("throws transient error during Outlook/IMAP messageId fallback on cache miss", async () => {
    providerKind = "outlook";
    currentProvider = {
      kind: "outlook",
      getMessage: vi.fn(async () => {
        throw new FakeTransientError("Graph timeout");
      }),
      errorKind: (err) => (err instanceof FakeTransientError ? err.kind : null),
    };

    await expect(
      readThread({
        accountId: "me@example.test",
        threadId: "conv-1",
        hydrate: true,
        messageId: "msg-outlook",
      }),
    ).rejects.toThrow("Graph timeout");
  });
});
