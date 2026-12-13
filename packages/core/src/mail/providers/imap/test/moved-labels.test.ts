import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "../../../../runtime/platform.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";

let database: DatabaseSync;

const summary = (id: string, labelIds: string[]): MessageSummary => ({
  id,
  threadId: id,
  subject: "Hello",
  fromEmail: "them@example.com",
  fromName: "Them",
  to: "me@example.com",
  snippet: "Hi",
  date: 1,
  unread: labelIds.includes("UNREAD"),
  starred: labelIds.includes("STARRED"),
  labelIds,
  hasAttachments: false,
});

beforeEach(() => {
  vi.resetModules();
  database = new DatabaseSync(":memory:");
});

afterEach(() => {
  database.close();
});

describe("gmail:getCachedLabelIds for moved IMAP messages", () => {
  it("resolves a moved-to-Trash IMAP message to TRASH via its pre-move ID within the same account", async () => {
    const { setPlatform } = await import("../../../../runtime/platform.ts");
    const files = new Map<string, string>();
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: () => {},
      onResume: () => () => {},
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
      secrets: {
        get: async () => null,
        set: async () => {},
        delete: async () => {},
      },
    } as unknown as Platform);

    const accountStore = await import("../../../accounts/account-store.ts");
    const mailStore = await import("../../../storage/mail-store.ts");
    const { rememberMove } = await import("../reads.ts");
    const { reading } = await import("../../../operations/reading.ts");

    const accountA = "imap:alice@imap.test";
    const accountB = "imap:bob@imap.test";
    await accountStore.addAccount({
      id: accountA,
      email: "alice@imap.test",
      name: "Alice",
      provider: "imap",
      imap: {
        username: "alice",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });
    await accountStore.addAccount({
      id: accountB,
      email: "bob@imap.test",
      name: "Bob",
      provider: "imap",
      imap: {
        username: "bob",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });

    const preMoveId = "100:42:INBOX";
    const trashId = "200:7:Trash";

    mailStore.upsertMessages(accountA, [summary(preMoveId, ["INBOX", "UNREAD"])]);
    mailStore.upsertMessages(accountB, [summary(preMoveId, ["INBOX", "UNREAD"])]);

    // Simulate imap/writes.ts moving accountA's message to Trash (rename + rememberMove).
    mailStore.renameMessage(accountA, preMoveId, trashId, ["TRASH", "UNREAD"]);
    rememberMove(accountA, preMoveId, trashId);

    const getCachedLabelIds = (params: { accountId: string; messageId: string }) =>
      Effect.runSync(reading.getCachedLabelIds(params));

    // Account A's pre-move notification ID resolves to the moved Trash row's labels.
    expect(getCachedLabelIds({ accountId: accountA, messageId: preMoveId })).toEqual([
      "TRASH",
      "UNREAD",
    ]);
    // Account B shares the same pre-move IMAP ID string but must NOT inherit account A's move.
    expect(getCachedLabelIds({ accountId: accountB, messageId: preMoveId })).toEqual([
      "INBOX",
      "UNREAD",
    ]);
  });

  it("handles round-trip folder renames (First -> Second -> First) without alias cycles", async () => {
    const { setPlatform } = await import("../../../../runtime/platform.ts");
    const files = new Map<string, string>();
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: () => {},
      onResume: () => () => {},
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
      secrets: {
        get: async () => null,
        set: async () => {},
        delete: async () => {},
      },
    } as unknown as Platform);

    const accountStore = await import("../../../accounts/account-store.ts");
    const mailStore = await import("../../../storage/mail-store.ts");
    const { currentId, rememberMove } = await import("../reads.ts");
    const { reading } = await import("../../../operations/reading.ts");

    const account = "imap:roundtrip@imap.test";
    await accountStore.addAccount({
      id: account,
      email: "roundtrip@imap.test",
      name: "Roundtrip",
      provider: "imap",
      imap: {
        username: "roundtrip",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });

    const firstId = "100:42:First";
    const secondId = "100:42:Second";
    const thirdId = "100:42:Third";

    mailStore.upsertMessages(account, [summary(firstId, ["folder:First", "UNREAD"])]);

    // First -> Second -> First with unchanged UIDVALIDITY
    mailStore.renameMessage(account, firstId, secondId, ["folder:Second", "UNREAD"]);
    rememberMove(account, firstId, secondId);
    mailStore.renameMessage(account, secondId, firstId, ["folder:First"]);
    rememberMove(account, secondId, firstId);

    expect(currentId(account, firstId)).toBe(firstId);
    expect(currentId(account, secondId)).toBe(firstId);

    const getCachedLabelIds = (params: { accountId: string; messageId: string }) =>
      Effect.runSync(reading.getCachedLabelIds(params));
    expect(getCachedLabelIds({ accountId: account, messageId: firstId })).toEqual(["folder:First"]);
    expect(getCachedLabelIds({ accountId: account, messageId: secondId })).toEqual([
      "folder:First",
    ]);

    // 3-step round-trip: First -> Second -> Third -> First
    rememberMove(account, firstId, secondId);
    rememberMove(account, secondId, thirdId);
    rememberMove(account, thirdId, firstId);
    expect(currentId(account, firstId)).toBe(firstId);
    expect(currentId(account, secondId)).toBe(firstId);
    expect(currentId(account, thirdId)).toBe(firstId);
  });

  it("broadcasts confirmed deletions and distinguishes them from uncached arrivals in getCachedLabelIds", async () => {
    const { setPlatform } = await import("../../../../runtime/platform.ts");
    const files = new Map<string, string>();
    const broadcasts: { channel: string; params: unknown }[] = [];
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: (channel: string, params?: unknown) => broadcasts.push({ channel, params }),
      onResume: () => () => {},
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
      secrets: {
        get: async () => null,
        set: async () => {},
        delete: async () => {},
      },
    } as unknown as Platform);

    const accountStore = await import("../../../accounts/account-store.ts");
    const mailStore = await import("../../../storage/mail-store.ts");
    const { reading } = await import("../../../operations/reading.ts");

    const account = "me@gmail.test";
    await accountStore.addAccount({ id: account, email: account, name: "Me" });
    mailStore.upsertMessages(account, [summary("m-deleted", ["INBOX", "UNREAD"])]);

    mailStore.applyHistoryChanges(account, [{ kind: "deleted", id: "m-deleted" }]);
    expect(broadcasts).toContainEqual({
      channel: "gmail:messages-deleted",
      params: { accountId: account, messageIds: ["m-deleted"] },
    });

    const getCachedLabelIds = (params: { accountId: string; messageId: string }) =>
      Effect.runSync(reading.getCachedLabelIds(params));
    // Confirmed deletion returns [] (not unread) without needing a network fetch.
    expect(getCachedLabelIds({ accountId: account, messageId: "m-deleted" })).toEqual([]);
    // Uncached arrival still returns null so its alert is preserved.
    expect(getCachedLabelIds({ accountId: account, messageId: "m-uncached" })).toBeNull();
  });

  it("records confirmed deletions and broadcasts once even when no cached SQLite row existed", async () => {
    const { setPlatform } = await import("../../../../runtime/platform.ts");
    const files = new Map<string, string>();
    const broadcasts: { channel: string; params: unknown }[] = [];
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: (channel: string, params?: unknown) => broadcasts.push({ channel, params }),
      onResume: () => () => {},
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
      secrets: {
        get: async () => null,
        set: async () => {},
        delete: async () => {},
      },
    } as unknown as Platform);

    const accountStore = await import("../../../accounts/account-store.ts");
    const mailStore = await import("../../../storage/mail-store.ts");
    const { reading } = await import("../../../operations/reading.ts");

    const account = "me@gmail.test";
    await accountStore.addAccount({ id: account, email: account, name: "Me" });

    // Opening an uncached message that the provider reports as notFound calls deleteMessage with no SQLite row.
    expect(mailStore.deleteMessage(account, "m-uncached-gone")).toBe(false);
    expect(mailStore.wasMessageDeleted(account, "m-uncached-gone")).toBe(true);
    expect(broadcasts).toEqual([
      {
        channel: "gmail:messages-deleted",
        params: { accountId: account, messageIds: ["m-uncached-gone"] },
      },
    ]);

    // Repeating deleteMessage for the already-recorded deletion does not re-broadcast.
    expect(mailStore.deleteMessage(account, "m-uncached-gone")).toBe(false);
    expect(broadcasts).toHaveLength(1);

    const getCachedLabelIds = (params: { accountId: string; messageId: string }) =>
      Effect.runSync(reading.getCachedLabelIds(params));
    expect(getCachedLabelIds({ accountId: account, messageId: "m-uncached-gone" })).toEqual([]);

    // Re-syncing the same ID as unread clears the deletion marker and returns live labels.
    mailStore.upsertMessages(account, [summary("m-uncached-gone", ["INBOX", "UNREAD"])]);
    expect(mailStore.wasMessageDeleted(account, "m-uncached-gone")).toBe(false);
    expect(getCachedLabelIds({ accountId: account, messageId: "m-uncached-gone" })).toEqual([
      "INBOX",
      "UNREAD",
    ]);
  });

  it("resolves a queued IMAP read's folder inside withImap after an earlier rename runs", async () => {
    const selectedPaths: string[] = [];
    let currentFolders = [
      { path: "Old", name: "Old", delimiter: "/", flags: [], specialUse: null, selectable: true },
    ];
    const fakeClient = {
      isOpen: true,
      mailbox: null as { path: string; readOnly: boolean; uidValidity: number } | null,
      has: () => false,
      enable: async () => new Set<string>(),
      list: async () => currentFolders,
      select: async (path: string) => {
        selectedPaths.push(path);
        const mb = {
          path,
          readOnly: false,
          exists: 1,
          uidValidity: 100,
          uidNext: 43,
          highestModseq: null,
          flags: [],
          permanentFlags: [],
          vanished: [],
          changed: [],
        };
        fakeClient.mailbox = mb;
        return mb;
      },
      fetch: async (uids: number[]) => [
        {
          uid: uids[0]!,
          flags: ["\\Seen"],
          internalDate: new Date("2026-01-01T00:00:00Z"),
          envelope: {
            subject: "Moved",
            from: [{ name: "Sender", address: "sender@example.test" }],
            to: [{ name: "Me", address: "me@imap.test" }],
            messageId: "<moved@example.test>",
          },
          source: new TextEncoder().encode(
            "From: sender@example.test\r\nTo: me@imap.test\r\nSubject: Moved\r\n\r\nHello",
          ),
        },
      ],
      logout: async () => {
        fakeClient.isOpen = false;
      },
      close: () => {
        fakeClient.isOpen = false;
      },
    };

    vi.doMock("../../../protocols/index.ts", async (actual) => ({
      ...(await actual<object>()),
      connectImap: async () => fakeClient,
    }));

    const { setPlatform } = await import("../../../../runtime/platform.ts");
    const files = new Map<string, string>();
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: () => {},
      onResume: () => () => {},
      asyncContext: () => ({
        run: (_v: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
      secrets: {
        get: async () => null,
        set: async () => {},
        delete: async () => {},
      },
    } as unknown as Platform);

    const accountStore = await import("../../../accounts/account-store.ts");
    const { setImapPassword } = await import("../../../accounts/imap-passwords.ts");
    const { closeImap, withImap } = await import("../connection.ts");
    const { forgetFolders } = await import("../folders.ts");
    const { getMessage, rememberMove } = await import("../reads.ts");

    const account = "imap:queued@imap.test";
    await accountStore.addAccount({
      id: account,
      email: "queued@imap.test",
      name: "Queued",
      provider: "imap",
      imap: {
        username: "queued",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });
    await setImapPassword(account, "secret");

    try {
      let finishRename!: () => void;
      const renameOp = withImap(account, async () => {
        await new Promise<void>((resolve) => (finishRename = resolve));
        currentFolders = [
          {
            path: "New",
            name: "New",
            delimiter: "/",
            flags: [],
            specialUse: null,
            selectable: true,
          },
        ];
        forgetFolders(account);
        rememberMove(account, "100:42:Old", "100:42:New");
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Queue the read while renameOp holds the command connection.
      const readOp = getMessage(account, "100:42:Old", {
        signal: new AbortController().signal,
        mark: () => {},
      });
      finishRename();
      const [_, detail] = await Promise.all([renameOp, readOp]);
      expect(selectedPaths).toEqual(["New"]);
      expect(detail.id).toBe("100:42:New");
      expect(detail.bodyText).toContain("Hello");
    } finally {
      closeImap(account);
      vi.doUnmock("../../../protocols/index.ts");
    }
  });
});
