import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { describe, expect, it } from "vite-plus/test";

import type { ListMessagesResult } from "./api.ts";
import type { MessageSummary } from "./types.ts";
import { previewChange, refreshAfterChange } from "./optimistic-changes.ts";
import { queryKeys } from "./query-keys.ts";

function row(accountId?: string): MessageSummary {
  return {
    accountId,
    id: "same",
    threadId: "thread",
    date: 1,
    labelIds: ["INBOX", "UNREAD"],
    fromEmail: "a@example.com",
    fromName: "A",
    to: "b@example.com",
    subject: "Hi",
    snippet: "",
    unread: true,
    starred: false,
    hasAttachments: false,
  };
}

const combined = queryKeys.combinedMessages(
  ["a", "b"].map((accountId) => ({ accountId, allOf: ["INBOX"], noneOf: [] })),
);
const search = ["gmail-search", "remote", "hi", "a,b"];
const filtered = queryKeys.search("", "hi");
const alias = queryKeys.thread("a", "thread", "alias@example.com");
const labels = queryKeys.labels("a");

function setup() {
  const qc = new QueryClient();
  for (const key of [combined, search, filtered]) {
    qc.setQueryData(key, {
      pages: [{ messages: [row("a"), row("b")], estimate: 2 }],
      pageParams: [undefined],
    });
  }
  qc.setQueryData(queryKeys.messages("a", "INBOX"), {
    pages: [{ messages: [row()] }],
    pageParams: [undefined],
  });
  qc.setQueryData(queryKeys.thread("a", "thread"), [row()]);
  qc.setQueryData(alias, [row("a")]);
  qc.setQueryData(labels, [{ id: "INBOX", type: "system", name: "Inbox", total: 3, unread: 2 }]);
  qc.setQueryData(queryKeys.message("a", "same"), { ...row(), body: "kept" });
  const rows = (key: readonly unknown[]) =>
    qc.getQueryData<InfiniteData<ListMessagesResult>>(key)!.pages[0]!.messages;
  return { qc, rows };
}

describe("optimistic mailbox changes", () => {
  it("keeps the first body and search requests alive when opening marks a thread read", async () => {
    const qc = new QueryClient();
    const key = queryKeys.message("a", "same");
    const thread = queryKeys.thread("a", "thread");
    qc.setQueryData(thread, [row()]);
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const body = qc.fetchQuery({
      queryKey: key,
      queryFn: async () => {
        await waiting;
        return { ...row(), bodyText: "Dinner Saturday?" };
      },
    });
    const results = qc.fetchQuery({
      queryKey: search,
      queryFn: async () => {
        await waiting;
        return { pages: [{ messages: [row("b")] }] };
      },
    });
    const done = Promise.allSettled([body, results]);
    previewChange(qc, {
      accountId: "a",
      threadId: "thread",
      action: "labels",
      removeLabelIds: ["UNREAD"],
    });
    finish();
    expect((await done).map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(qc.getQueryData(key)).toMatchObject({ bodyText: "Dinner Saturday?" });
    expect(qc.getQueryData(thread)).toMatchObject([{ unread: false }]);
  });

  it("cancels the affected refresh while leaving another thread in the same mailbox alone", async () => {
    const { qc } = setup();
    const another = queryKeys.thread("a", "other");
    const untouched = { ...row(), threadId: "other", id: "another" };
    qc.setQueryData(another, [untouched]);
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const results = Promise.allSettled([
      qc.fetchQuery({
        queryKey: alias,
        queryFn: async () => {
          await waiting;
          return [row()];
        },
      }),
      qc.fetchQuery({
        queryKey: another,
        queryFn: async () => {
          await waiting;
          return [{ ...untouched, subject: "New" }];
        },
      }),
    ]);
    previewChange(qc, {
      accountId: "a",
      threadId: "thread",
      action: "labels",
      removeLabelIds: ["UNREAD"],
    });
    expect(qc.getQueryState(alias)?.fetchStatus).toBe("idle");
    expect(qc.getQueryState(another)?.fetchStatus).toBe("fetching");
    finish();
    await results;
    expect(qc.getQueryData(alias)).toMatchObject([{ unread: false }]);
    expect(qc.getQueryData(another)).toMatchObject([{ subject: "New" }]);
  });

  it("uses the owner on mixed lists and the query owner on individual ones", () => {
    const { qc, rows } = setup();
    const rollback = previewChange(qc, {
      accountId: "a",
      messageId: "same",
      action: "labels",
      addLabelIds: ["STARRED"],
    });
    for (const key of [combined, search, filtered]) {
      expect(rows(key).map((m) => m.starred)).toEqual([true, false]);
    }
    expect(rows(queryKeys.messages("a", "INBOX"))[0]?.starred).toBe(true);
    expect(qc.getQueryData(queryKeys.message("a", "same"))).toMatchObject({
      starred: true,
      body: "kept",
    });
    expect(qc.getQueryData(alias)).toMatchObject([{ starred: true }]);
    rollback();
    for (const key of [combined, search, filtered]) expect(rows(key)).toEqual([row("a"), row("b")]);
    expect(qc.getQueryData(alias)).toEqual([row("a")]);
  });

  it("counts a message only once across a reader, an alias, and search", () => {
    const { qc } = setup();
    const rollback = previewChange(qc, {
      accountId: "a",
      threadId: "thread",
      action: "labels",
      removeLabelIds: ["UNREAD"],
    });
    expect(qc.getQueryData(labels)).toMatchObject([{ unread: 1, total: 3 }]);
    rollback();
    expect(qc.getQueryData(labels)).toMatchObject([{ unread: 2, total: 3 }]);
  });

  it("restores even the search page after an unsuccessful trash", () => {
    const { qc, rows } = setup();
    const rollback = previewChange(qc, {
      accountId: "a",
      messageId: "same",
      action: "trash",
    });
    expect(rows(combined)).toEqual([row("b")]);
    expect(rows(search)[0]?.labelIds).toContain("TRASH");
    expect(rows(search)[1]).toEqual(row("b"));
    rollback();
    expect(rows(search)).toEqual([row("a"), row("b")]);
    expect(qc.getQueryData(search)).toMatchObject({ pages: [{ estimate: 2 }] });
  });

  it("clears the owning mailbox's detail, alias and search when permanently deleting", () => {
    const { qc, rows } = setup();
    const rollback = previewChange(qc, {
      accountId: "a",
      threadIds: ["thread"],
      action: "delete",
    });
    expect(rows(search)).toEqual([row("b")]);
    expect(qc.getQueryData(alias)).toEqual([]);
    expect(qc.getQueryData(queryKeys.message("a", "same"))).toBeNull();
    rollback();
    expect(qc.getQueryData(queryKeys.message("a", "same"))).toMatchObject({ body: "kept" });
    expect(qc.getQueryData(alias)).toEqual([row("a")]);
  });

  it("reconciles an older failure without overwriting a newer edit", () => {
    const { qc, rows } = setup();
    const rollback = previewChange(qc, {
      accountId: "a",
      messageId: "same",
      action: "labels",
      addLabelIds: ["STARRED"],
    });
    previewChange(qc, {
      accountId: "b",
      messageId: "same",
      action: "labels",
      removeLabelIds: ["UNREAD"],
    });
    rollback();
    expect(rows(search)[1]?.unread).toBe(false);
    expect(qc.getQueryState(search)?.isInvalidated).toBe(true);
  });

  it("refetches search for moves and avoids reloading pages on flag changes", () => {
    const { qc } = setup();
    refreshAfterChange(qc, "a", true);
    expect(qc.getQueryState(labels)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(search)?.isInvalidated).toBe(false);
    refreshAfterChange(qc, "a");
    expect(qc.getQueryState(search)?.isInvalidated).toBe(true);
  });
});
