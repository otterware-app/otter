import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { MessageSummary } from "@otter/contracts/mail-model";

let database: DatabaseSync;
let store: typeof import("@otter/extension-mail/core/storage/mail-store");

const row = (id: string, threadId: string, date: number, labels: string[]): MessageSummary => ({
  id,
  threadId,
  subject: threadId,
  fromEmail: "them@example.com",
  fromName: "Them",
  to: "me@example.com",
  snippet: "",
  date,
  unread: false,
  starred: false,
  labelIds: labels,
  hasAttachments: false,
});

async function open(prepare?: (db: DatabaseSync) => void) {
  vi.resetModules();
  database = new DatabaseSync(":memory:");
  prepare?.(database);
  const { setTestHost } = await import("@otter/runtime/test-host");
  setTestHost({
    database: () => database as unknown as SqlDatabase,
    broadcast: () => {},
    onResume: () => () => {},
    log: () => {},
  } as unknown as Platform);
  store = await import("@otter/extension-mail/core/storage/mail-store");
}

beforeEach(async () => {
  await open();
  await Effect.runPromise(
    store.upsertMessages("me", [
      row("old", "replied", 100, ["INBOX"]),
      row("draft", "replied", 300, ["DRAFT"]),
      row("newer", "other", 200, ["INBOX"]),
      row("compose", "new", 400, ["DRAFT"]),
    ]),
  );
});
afterEach(() => database.close());

it("a draft doesn't move its thread up the list", async () => {
  const inbox = (await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 10))).messages;
  expect(inbox.map((m) => [m.threadId, m.id, m.date])).toEqual([
    ["other", "newer", 200],
    ["replied", "draft", 100],
  ]);
});

it("pages a dense Inbox by thread date and keeps older results in a sparse Inbox", async () => {
  const rows = [
    row("sent", "replied", 200, ["SENT"]),
    row("trashed", "replied", 600, ["TRASH"]),
    row("binned", "binned", 700, ["INBOX", "SPAM"]),
    row("draft-only", "draft-only", 150, ["INBOX", "DRAFT"]),
    row("one", "one", 810, ["INBOX"]),
    row("two", "two", 810, ["INBOX"]),
    row("two-copy", "two", 810, ["INBOX"]),
  ];
  await Effect.runPromise(store.upsertMessages("me", rows));
  const baseline = { aliases: [], sendAs: [] };
  for (const offset of [0, 1, 2, 3, 4]) {
    expect(await Effect.runPromise(store.getThreadsPage("me", "INBOX", offset, 1))).toEqual(
      await Effect.runPromise(store.getThreadsPage("me", "INBOX", offset, 1, baseline)),
    );
  }

  await Effect.runPromise(
    store.upsertMessages(
      "me",
      Array.from({ length: 1024 }, (_, i) => row(`archived-${i}`, `archived-${i}`, 1_000 + i, [])),
    ),
  );
  expect(await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 2))).toEqual(
    await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 2, baseline)),
  );
});

it("the Drafts view sorts by the drafts themselves", async () => {
  const drafts = (await Effect.runPromise(store.getThreadsPage("me", "DRAFT", 0, 10))).messages;
  expect(drafts.filter((m) => m.draftInThread).map((m) => m.id)).toEqual(["draft"]);
  expect(drafts.map((m) => [m.threadId, m.date])).toEqual([
    ["new", 400],
    ["replied", 300],
  ]);
});

it("pages drafts independently of siblings, newer incoming mail, bins, and alias boundaries", async () => {
  const alias = { address: "alias@example.com", sendAs: ["alias@example.com"] };
  await Effect.runPromise(
    store.upsertMessages("me", [
      { ...row("sibling", "replied", 500, ["DRAFT"]), subject: "Unsent", fromEmail: alias.address },
      row("reply", "replied", 800, ["INBOX"]),
      row("discarded", "replied", 900, ["TRASH", "DRAFT"]),
      row("junk", "other", 1100, ["SPAM", "DRAFT"]),
    ]),
  );
  const rules = [{ accountId: "me", allOf: ["DRAFT"], noneOf: [] }];
  expect((await Effect.runPromise(store.countLabel("me", "DRAFT"))).total).toBe(3);
  expect((await Effect.runPromise(store.countCombinedByRules(rules))).total).toBe(3);
  for (const page of [
    async (offset: number) =>
      await Effect.runPromise(store.getThreadsPage("me", "DRAFT", offset, 2)),
    async (offset: number) =>
      await Effect.runPromise(store.getCombinedThreadsByRules(rules, offset, 2)),
  ]) {
    expect(await page(0)).toMatchObject({
      hasMore: true,
      messages: [
        { id: "sibling", subject: "Unsent", date: 500, threadId: "replied" },
        { id: "compose", date: 400 },
      ],
    });
    expect(await page(2)).toMatchObject({
      hasMore: false,
      messages: [{ id: "draft", date: 300, threadId: "replied" }],
    });
  }
  expect(
    (await Effect.runPromise(store.getThreadsPage("me", "DRAFT", 0, 10, alias))).messages.map(
      (m) => m.id,
    ),
  ).toEqual(["sibling"]);
  expect(
    (
      await Effect.runPromise(
        store.getThreadsPage("me", "DRAFT", 0, 10, {
          aliases: [alias.address],
          sendAs: alias.sendAs,
        }),
      )
    ).messages.map((m) => m.id),
  ).toEqual(["compose", "draft"]);
});

it("replaces only the old message of a known draft, even when its thread changes", async () => {
  await Effect.runPromise(store.setDraftId("me", "draft", "stable"));
  await Effect.runPromise(store.setDraftId("me", "compose", "other"));
  await Effect.runPromise(store.upsertMessages("me", [row("updated", "new", 600, ["DRAFT"])]));
  await Effect.runPromise(store.setDraftId("me", "updated", "stable"));
  await Effect.runPromise(store.deleteOlderDraftVersions("me", "stable", "updated"));
  expect(
    (await Effect.runPromise(store.getThreadsPage("me", "DRAFT", 0, 10))).messages.map((m) => m.id),
  ).toEqual(["updated", "compose"]);
  expect(await Effect.runPromise(store.getDraftId("me", "draft"))).toBeNull();
});

it("keeps a message's Reply-To with its detail", async () => {
  const detail = { ...row("asked", "ticket", 500, ["INBOX"]), bodyHtml: null, bodyText: "Hi" };
  await Effect.runPromise(
    store.upsertMessageDetail("me", {
      ...detail,
      replyTo: "Support <help@example.com>",
      attachments: [],
    }),
  );
  expect((await Effect.runPromise(store.getMessageDetail("me", "asked")))?.replyTo).toBe(
    "Support <help@example.com>",
  );
  await Effect.runPromise(store.upsertMessageDetail("me", { ...detail, attachments: [] }));
  expect((await Effect.runPromise(store.getMessageDetail("me", "asked")))?.replyTo).toBeUndefined();
});

it("takes a summary's attachments until the message is downloaded, never its lack of them", async () => {
  const attached = async () =>
    (await Effect.runPromise(store.getThreadMessages("me", "trip")))[0].hasAttachments;
  const summary = { ...row("photos", "trip", 500, ["INBOX"]), hasAttachments: true };
  await Effect.runPromise(store.upsertMessages("me", [summary]));
  expect(await attached()).toBe(true);
  await Effect.runPromise(store.upsertMessages("me", [{ ...summary, hasAttachments: false }]));
  expect(await attached()).toBe(true);

  const detail = { ...summary, hasAttachments: false, bodyHtml: null, bodyText: "Hi" };
  await Effect.runPromise(store.upsertMessageDetail("me", { ...detail, attachments: [] }));
  expect(await attached()).toBe(false);
  await Effect.runPromise(store.upsertMessages("me", [summary]));
  expect(await attached()).toBe(false);
});

it("keeps a downloaded message's attachments when its body is read again", async () => {
  const attached = async () =>
    (await Effect.runPromise(store.getThreadMessages("me", "billing")))[0].hasAttachments;
  const summary = { ...row("invoice", "billing", 600, ["INBOX"]), hasAttachments: false };
  await Effect.runPromise(
    store.upsertMessageDetail("me", {
      ...summary,
      hasAttachments: true,
      bodyHtml: null,
      bodyText: "Attached",
      attachments: [{ id: "a1", filename: "invoice.pdf", mimeType: "application/pdf", size: 10 }],
    }),
  );
  await Effect.runPromise(store.invalidateMessageDetail("me", "invoice"));
  await Effect.runPromise(store.upsertMessages("me", [summary]));
  expect(await attached()).toBe(true);
});

it("reads details cached before Reply-To was kept again", async () => {
  database.close();
  await open((db) => {
    db.exec(`CREATE TABLE messages (
    accountId TEXT NOT NULL, id TEXT NOT NULL, threadId TEXT NOT NULL,
    fromName TEXT NOT NULL DEFAULT '', fromEmail TEXT NOT NULL DEFAULT '',
    toField TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '', date INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0,
    hasAttachments INTEGER NOT NULL DEFAULT 0, labelIds TEXT NOT NULL DEFAULT '[]',
    cc TEXT, bodyHtml TEXT, bodyText TEXT, attachments TEXT,
    detailFetched INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (accountId, id))`);
    db.exec(`INSERT INTO messages (accountId, id, threadId, bodyText, attachments, detailFetched)
      VALUES ('me', 'cached', 'cached', 'Hi', '[]', 1)`);
  });
  expect(await Effect.runPromise(store.getMessageDetail("me", "cached"))).toBeNull();
  expect(
    (await Effect.runPromise(store.getUndownloadedMessages("me", 10))).map((m) => m.id),
  ).toEqual(["cached"]);
});

it("rolls a conversation up from what's outside Trash and Junk, except in those views", async () => {
  await Effect.runPromise(
    store.upsertMessages("me", [
      { ...row("asked", "mixed", 500, ["INBOX", "STARRED"]), starred: true },
      row("reply", "mixed", 600, ["SENT"]),
      row("discarded", "mixed", 700, ["TRASH", "DRAFT"]),
    ]),
  );
  const [inbox] = (await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 1))).messages;
  expect(inbox).toMatchObject({ id: "reply", threadCount: 2, threadStarred: true });
  expect(inbox.threadLabelIds).not.toContain("TRASH");
  const [trash] = (await Effect.runPromise(store.getThreadsPage("me", "TRASH", 0, 1))).messages;
  expect(trash).toMatchObject({ id: "discarded", threadCount: 3 });
  expect(trash.threadLabelIds).toContain("TRASH");
});

it("counts a label's mail as its list shows it: what's in Trash and Junk only there", async () => {
  await Effect.runPromise(
    store.upsertLabels(
      "me",
      ["DRAFT", "TRASH", "category:Later"].map((id) => ({ id, name: id, type: "system" as const })),
    ),
  );
  await Effect.runPromise(
    store.upsertMessages("me", [
      row("discarded", "binned", 500, ["TRASH", "DRAFT", "category:Later"]),
      { ...row("later", "kept", 600, ["INBOX", "UNREAD", "category:Later"]), unread: true },
    ]),
  );
  await Effect.runPromise(store.recountLabels("me", ["DRAFT", "TRASH"]));
  const total = async (id: string) =>
    (await Effect.runPromise(store.getLabels("me"))).find((l) => l.id === id)?.total;
  expect(await total("DRAFT")).toBe(
    (await Effect.runPromise(store.getThreadsPage("me", "DRAFT", 0, 10))).messages.length,
  );
  expect(await total("TRASH")).toBe(1);
  expect(await Effect.runPromise(store.countLabel("me", "category:Later"))).toEqual({
    total: 1,
    unread: 1,
  });
});

it("moves a thread when its other messages change", async () => {
  const inbox = async () =>
    (await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 10))).messages.map(
      (m) => m.threadId,
    );
  expect(await inbox()).toEqual(["other", "replied"]);
  await Effect.runPromise(store.upsertMessages("me", [row("sent", "replied", 250, ["SENT"])]));
  expect(await inbox()).toEqual(["replied", "other"]);
  await Effect.runPromise(store.applyLabelChange("me", "sent", ["TRASH"], ["SENT"]));
  expect(await inbox()).toEqual(["other", "replied"]);
  await Effect.runPromise(store.deleteMessage("me", "newer"));
  expect(await inbox()).toEqual(["replied"]);
});

it("indexes a write's threads in its transaction, so no read catches up on a whole sync", async () => {
  const stale = () => database.prepare("SELECT COUNT(*) AS n FROM stale_threads").get()!.n;
  const indexed = (threadId: string) =>
    database
      .prepare("SELECT labelId FROM thread_labels WHERE threadId = ? ORDER BY labelId")
      .all(threadId)
      .map((r) => r.labelId);
  expect(stale()).toBe(0);
  await Effect.runPromise(store.upsertMessages("me", [row("later", "later", 500, ["INBOX"])]));
  expect(stale()).toBe(0);
  expect(indexed("later")).toEqual(["ALL_MAIL", "INBOX"]);
  await Effect.runPromise(
    store.applyHistoryChanges("me", [{ kind: "labelsAdded", id: "later", labelIds: ["STARRED"] }]),
  );
  expect(stale()).toBe(0);
  expect(indexed("later")).toEqual(["ALL_MAIL", "INBOX", "STARRED"]);
});

it("lists threads cached before they were indexed", async () => {
  database.close();
  await open((db) => {
    db.exec(`CREATE TABLE messages (
    accountId TEXT NOT NULL, id TEXT NOT NULL, threadId TEXT NOT NULL,
    fromName TEXT NOT NULL DEFAULT '', fromEmail TEXT NOT NULL DEFAULT '',
    toField TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '', date INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0,
    hasAttachments INTEGER NOT NULL DEFAULT 0, labelIds TEXT NOT NULL DEFAULT '[]',
    cc TEXT, bodyHtml TEXT, bodyText TEXT, attachments TEXT,
    detailFetched INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (accountId, id));
    CREATE TABLE message_labels (accountId TEXT NOT NULL, messageId TEXT NOT NULL,
    labelId TEXT NOT NULL, PRIMARY KEY (accountId, messageId, labelId));
    INSERT INTO messages (accountId, id, threadId, date) VALUES ('me', 'a', 'a', 1), ('me', 'b', 'b', 2);
    INSERT INTO message_labels VALUES ('me', 'a', 'INBOX'), ('me', 'b', 'INBOX');`);
  });
  expect(
    (await Effect.runPromise(store.getThreadsPage("me", "INBOX", 0, 10))).messages.map((m) => m.id),
  ).toEqual(["b", "a"]);
});

it("searches recipient and content together in Drafts without broadening Inbox", async () => {
  await Effect.runPromise(
    store.upsertMessages(
      "me",
      ["DRAFT", "INBOX"].map((label) => ({
        ...row(label, label, 600, [label]),
        to: "Willow <willow@example.org>",
        cc: "Birch <birch@example.org>",
        snippet: "Quarterly planning",
      })),
    ),
  );
  for (const query of ["willow planning", "birch quarterly"]) {
    expect(
      (
        await Effect.runPromise(store.searchMessages(query, "me", 0, 10, { labelId: "DRAFT" }))
      ).messages.map((m) => m.id),
    ).toEqual(["DRAFT"]);
    expect(
      (await Effect.runPromise(store.searchMessages(query, "me", 0, 10, { labelId: "INBOX" })))
        .messages,
    ).toEqual([]);
  }
});

it("keeps readable labels and complete attachments beside unreadable cache entries", async () => {
  const file = {
    id: "one",
    filename: "x",
    mimeType: "text/plain",
    size: 5,
    future: { revision: 1 },
  };
  database
    .prepare("UPDATE messages SET detailFetched=1,labelIds=?,attachments=? WHERE id='old'")
    .run(JSON.stringify([null, "INBOX", 42, "UNREAD"]), JSON.stringify([{}, file, null]));
  expect(await Effect.runPromise(store.getMessageDetail("me", "old"))).toMatchObject({
    labelIds: ["INBOX", "UNREAD"],
    attachments: [file],
  });
});

it("retains a deletion marker when indexing a reinserted message fails", async () => {
  await Effect.runPromise(store.deleteMessage("me", "old"));
  database.exec(
    "CREATE TRIGGER refusal BEFORE INSERT ON thread_labels BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  await expect(
    Effect.runPromise(store.upsertMessages("me", [row("old", "replied", 100, ["INBOX"])])),
  ).rejects.toThrow();
  expect(store.wasMessageDeleted("me", "old")).toBe(true);
});

it("keeps a completed draft deletion if cleanup of the next draft fails", async () => {
  database.exec(
    "UPDATE messages SET draftId='shared' WHERE id IN ('draft','compose'); CREATE TRIGGER refusal BEFORE DELETE ON messages WHEN (SELECT count(*) FROM messages WHERE draftId='shared')=1 BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  await expect(
    Effect.runPromise(store.deleteOlderDraftVersions("me", "shared", "keep")),
  ).rejects.toThrow();
  const remaining = database.prepare("SELECT id FROM messages WHERE draftId='shared'").all();
  expect(remaining).toHaveLength(1);
  for (const id of ["draft", "compose"])
    expect(store.wasMessageDeleted("me", id)).toBe(id !== remaining[0].id);
});
