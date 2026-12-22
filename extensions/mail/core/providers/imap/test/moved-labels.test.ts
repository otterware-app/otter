import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { MessageSummary } from "@otter/contracts/mail-model";
import { addAccount } from "@otter/runtime/connections/account-store";
import { setImapPassword } from "@otter/runtime/connections/imap-passwords";
import { gate } from "@otter/runtime/testing";
import { reading } from "../../../operations/reading.ts";
import * as mailStore from "../../../storage/mail-store.ts";
import { closeImap, useImapClient } from "../connection.ts";
import { forgetFolders } from "../folders.ts";
import { currentId, getMessage, rememberMove } from "../reads.ts";
import { useNodePlatform } from "./node-platform.ts";

const openImap = vi.hoisted(() => vi.fn());
vi.mock("../../../protocols/imap/client.ts", async (actual) => ({
  ...(await actual<object>()),
  openImap,
}));

const broadcasts: { channel: string; params: unknown }[] = [];
beforeEach(() => {
  const host = useNodePlatform();
  const database = host.database();
  broadcasts.length = 0;
  host.broadcast = (channel, params) => broadcasts.push({ channel, params });
  return () => {
    if (database instanceof DatabaseSync) database.close();
  };
});

async function addImapAccount(username: string) {
  const email = `${username}@imap.test`;
  const id = `imap:${email}`;
  await Effect.runPromise(
    addAccount({
      id,
      email,
      name: username,
      provider: "imap",
      imap: {
        username,
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    }),
  );
  return id;
}

const getCachedLabelIds = (accountId: string, messageId: string) =>
  Effect.runSync(reading.getCachedLabelIds({ accountId, messageId }));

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

describe("gmail:getCachedLabelIds for moved IMAP messages", () => {
  it("resolves a moved-to-Trash IMAP message to TRASH via its pre-move ID within the same account", async () => {
    const accountA = await addImapAccount("alice");
    const accountB = await addImapAccount("bob");
    const preMoveId = "100:42:INBOX";
    const trashId = "200:7:Trash";

    await Effect.runPromise(
      mailStore.upsertMessages(accountA, [summary(preMoveId, ["INBOX", "UNREAD"])]),
    );
    await Effect.runPromise(
      mailStore.upsertMessages(accountB, [summary(preMoveId, ["INBOX", "UNREAD"])]),
    );

    await Effect.runPromise(
      mailStore.renameMessage(accountA, preMoveId, trashId, ["TRASH", "UNREAD"]),
    );
    rememberMove(accountA, preMoveId, trashId);

    expect(getCachedLabelIds(accountA, preMoveId)).toEqual(["TRASH", "UNREAD"]);
    expect(getCachedLabelIds(accountB, preMoveId)).toEqual(["INBOX", "UNREAD"]);
  });

  it("handles round-trip folder renames (First -> Second -> First) without alias cycles", async () => {
    const account = await addImapAccount("roundtrip");
    const firstId = "100:42:First";
    const secondId = "100:42:Second";
    const thirdId = "100:42:Third";

    await Effect.runPromise(
      mailStore.upsertMessages(account, [summary(firstId, ["folder:First", "UNREAD"])]),
    );

    await Effect.runPromise(
      mailStore.renameMessage(account, firstId, secondId, ["folder:Second", "UNREAD"]),
    );
    rememberMove(account, firstId, secondId);
    await Effect.runPromise(mailStore.renameMessage(account, secondId, firstId, ["folder:First"]));
    rememberMove(account, secondId, firstId);

    expect(currentId(account, firstId)).toBe(firstId);
    expect(currentId(account, secondId)).toBe(firstId);

    expect(getCachedLabelIds(account, firstId)).toEqual(["folder:First"]);
    expect(getCachedLabelIds(account, secondId)).toEqual(["folder:First"]);

    rememberMove(account, firstId, secondId);
    rememberMove(account, secondId, thirdId);
    rememberMove(account, thirdId, firstId);
    expect(currentId(account, firstId)).toBe(firstId);
    expect(currentId(account, secondId)).toBe(firstId);
    expect(currentId(account, thirdId)).toBe(firstId);
  });

  it("broadcasts confirmed deletions and distinguishes them from uncached arrivals in getCachedLabelIds", async () => {
    const account = "me@gmail.test";
    await Effect.runPromise(addAccount({ id: account, email: account, name: "Me" }));
    await Effect.runPromise(
      mailStore.upsertMessages(account, [summary("m-deleted", ["INBOX", "UNREAD"])]),
    );

    await Effect.runPromise(
      mailStore.applyHistoryChanges(account, [{ kind: "deleted", id: "m-deleted" }]),
    );
    expect(broadcasts).toContainEqual({
      channel: "gmail:messages-deleted",
      params: { accountId: account, messageIds: ["m-deleted"] },
    });

    expect(getCachedLabelIds(account, "m-deleted")).toEqual([]);
    expect(getCachedLabelIds(account, "m-uncached")).toBeNull();
  });

  it("records confirmed deletions and broadcasts once even when no cached SQLite row existed", async () => {
    const account = "me@gmail.test";
    await Effect.runPromise(addAccount({ id: account, email: account, name: "Me" }));

    // Opening an uncached message that the provider reports as notFound calls deleteMessage with no SQLite row.
    expect(await Effect.runPromise(mailStore.deleteMessage(account, "m-uncached-gone"))).toBe(
      false,
    );
    expect(mailStore.wasMessageDeleted(account, "m-uncached-gone")).toBe(true);
    expect(broadcasts).toEqual([
      {
        channel: "gmail:messages-deleted",
        params: { accountId: account, messageIds: ["m-uncached-gone"] },
      },
    ]);

    expect(await Effect.runPromise(mailStore.deleteMessage(account, "m-uncached-gone"))).toBe(
      false,
    );
    expect(broadcasts).toHaveLength(1);

    expect(getCachedLabelIds(account, "m-uncached-gone")).toEqual([]);

    await Effect.runPromise(
      mailStore.upsertMessages(account, [summary("m-uncached-gone", ["INBOX", "UNREAD"])]),
    );
    expect(mailStore.wasMessageDeleted(account, "m-uncached-gone")).toBe(false);
    expect(getCachedLabelIds(account, "m-uncached-gone")).toEqual(["INBOX", "UNREAD"]);
  });

  it("resolves a queued IMAP read's folder inside useImapClient after an earlier rename runs", async () => {
    const selectedPaths: string[] = [];
    let currentFolders = [
      { path: "Old", name: "Old", delimiter: "/", flags: [], specialUse: null, selectable: true },
    ];
    const fakeClient = {
      isOpen: true,
      mailbox: null as { path: string; readOnly: boolean; uidValidity: number } | null,
      has: () => false,
      enable: () => Effect.succeed(new Set<string>()),
      list: () => Effect.succeed(currentFolders),
      select: (path: string) =>
        Effect.sync(() => {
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
        }),
      fetch: (uids: number[]) =>
        Effect.succeed([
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
        ]),
      logout: () =>
        Effect.sync(() => {
          fakeClient.isOpen = false;
        }),
      close: () => {
        fakeClient.isOpen = false;
      },
    };

    openImap.mockReturnValueOnce(Effect.succeed(fakeClient));
    const account = await addImapAccount("queued");
    await Effect.runPromise(setImapPassword(account, "secret"));

    try {
      const started = gate();
      const finishRename = gate();
      const renameOp = Effect.runPromise(
        useImapClient(account, () =>
          Effect.gen(function* () {
            started.resolve();
            yield* Effect.promise(() => finishRename.promise);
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
          }),
        ),
      );
      await started.promise;

      const readOp = Effect.runPromise(
        getMessage(account, "100:42:Old", {
          mark: () => {},
        }),
      );
      finishRename.resolve();
      const [_, detail] = await Promise.all([renameOp, readOp]);
      expect(selectedPaths).toEqual(["New"]);
      expect(detail.id).toBe("100:42:New");
      expect(detail.bodyText).toContain("Hello");
    } finally {
      await Effect.runPromise(closeImap(account));
    }
  });
});
