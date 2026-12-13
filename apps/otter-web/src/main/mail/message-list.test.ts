import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vite-plus/test";
import { queryKeys } from "@otter/client/mail/query-keys";
import type { MessageDetail, MessageSummary } from "@otter/client/mail/types";
import { findCachedThreadId, warmListCache } from "./list-cache";
import { movesToLabel } from "./list-moves";
import {
  adjacentMessage,
  emptySelection,
  extendRange,
  rowKey,
  selectRange,
  selectedThreads,
  toggleRow,
  withoutRows,
} from "./list-selection";
import { listEntries, listOffsets, threadKey, visibleRange } from "./virtual-list";

function row(accountId: string, id = "shared"): MessageSummary {
  return {
    id,
    accountId,
    threadId: id,
    date: new Date(2026, 1, 1, 11, 45).getTime(),
    fromName: "",
    fromEmail: "",
    to: "",
    subject: "",
    snippet: "",
    labelIds: ["INBOX"],
    unread: false,
    starred: false,
    hasAttachments: false,
  };
}

const work = row("work");
const home = row("personal");
const keyOf = (message: MessageSummary) => rowKey(message, "fallback");

describe("selecting conversations in lists across mailboxes", () => {
  it("can pick one of two equal message ids and preserve the open one on option-click", () => {
    const workKey = keyOf(work);
    const homeKey = keyOf(home);
    const single = toggleRow(emptySelection(), workKey);
    expect(single.checked.has(homeKey)).toBe(false);
    expect(toggleRow(emptySelection(), homeKey, workKey).checked).toEqual(
      new Set([workKey, homeKey]),
    );
    expect(rowKey({ id: "id" }, "fallback")).toBe(keyOf(row("fallback", "id")));
    expect(keyOf(row("account:y", "z"))).not.toBe(keyOf(row("account", "y:z")));
  });

  it("captures delete targets with their owners before the visible account can change", () => {
    const local = { ...work, accountId: undefined };
    const targets = selectedThreads([local, home], "work");
    local.threadId = "newer";
    expect([...targets]).toEqual([
      ["work", ["shared"]],
      ["personal", ["shared"]],
    ]);
  });

  it("moves through expanded replies in both directions without crossing mailbox identity", () => {
    const rows = [work, home];
    const children = [row("work", "first"), row("work", "last")];
    const replies = (message: MessageSummary) => (message === work ? children : []);
    expect(adjacentMessage(rows, null, null, 1, replies)?.row).toBe(work);
    expect(adjacentMessage(rows, work, null, 1, replies)?.focus).toBe(children[0]);
    expect(adjacentMessage(rows, work, children[0], -1, replies)).toEqual({ row: work });
    expect(adjacentMessage(rows, work, children[1], 1, replies)?.row).toBe(home);
    expect(adjacentMessage(rows, home, null, -1, replies)).toEqual({
      row: work,
      focus: children[1],
    });
    expect(adjacentMessage(rows, home, null, 1, replies)).toBeUndefined();
  });

  it("extends both ways and shrinks back to the original anchor", () => {
    const keys = [work, home, row("last")].map(keyOf);
    const range = selectRange(emptySelection(), keys, keys[0], keys[2]);
    expect(range.checked).toEqual(new Set(keys));
    const shrink = extendRange(range, keys, keys[2], -1)!;
    expect(shrink.checked).toEqual(new Set(keys.slice(0, 2)));
    const fromMiddle = extendRange(emptySelection(), keys, keys[1], -1)!;
    expect(extendRange(fromMiddle, keys, keys[1], 1)?.checked).toEqual(new Set([keys[1]]));
    const collapsed = withoutRows(shrink, new Set([keys[0], keys[1]]));
    expect(collapsed).toEqual(emptySelection());
  });

  it("resolves matching folder names in each account without losing unrelated categories", () => {
    const target = { id: "folder:done", name: "Done", type: "user" as const };
    const category = { ...target, id: "category:blue", name: "Blue" };
    const moves = movesToLabel(
      [{ ...work, labelIds: ["INBOX", category.id] }, home, row("no-match")],
      "unused",
      [
        { accountId: "work", labels: [target, category] },
        { accountId: "personal", labels: [{ ...target, id: "123" }] },
      ],
      "Done",
      "INBOX",
    );
    expect(moves).toMatchObject([
      { owner: "work", targetId: "folder:done", remove: ["INBOX"], leavesView: true },
      { owner: "personal", targetId: "123", remove: ["INBOX"], leavesView: true },
    ]);
  });
});

describe("the virtual mail list", () => {
  it("excludes collapsed rows from navigation and applies measured heights to only their owner", () => {
    const older = { ...row("other"), date: new Date(2026, 0, 20, 10).getTime() };
    const { entries, visible } = listEntries(
      [home, work, older],
      "work",
      true,
      new Set([new Date(2026, 0, 20).getTime()]),
    );
    expect(visible).toEqual([home, work]);
    expect(entries.map((entry) => entry.kind)).toEqual(["day", "message", "message", "day"]);
    const heights = new Map([[keyOf(home), 85]]);
    const expanded = new Set([threadKey(work, "work")]);
    expect([...listOffsets(entries, heights, true, expanded, "work")]).toEqual([
      0, 40, 125, 309, 349,
    ]);
  });

  it("covers the viewport at both ends and after a big jump, with room for overscan", () => {
    const offsets = Float64Array.from({ length: 5001 }, (_, i) => i * 80);
    expect(visibleRange(0, 900, offsets).startIdx).toBe(0);
    expect(visibleRange(399000, 1000, offsets).endIdx).toBe(5000);
    const { startIdx, endIdx } = visibleRange(250000, 750, offsets);
    expect(offsets[startIdx]).toBeLessThan(250000);
    expect(offsets[endIdx]).toBeGreaterThan(250750);
    expect(endIdx - startIdx).toBeLessThan(40);
    expect(visibleRange(0, 900, new Float64Array(1))).toEqual({ startIdx: 0, endIdx: 0 });
  });
});

describe("warming the reader from the local list cache", () => {
  const accountId = work.accountId!;
  const messageId = work.id;
  const threadId = work.threadId;
  const detail: MessageDetail = { ...work, bodyHtml: null, bodyText: "old", attachments: [] };
  const batch = {
    messages: [{ accountId, messageId, detail }],
    threads: [{ accountId, threadId, messages: [work] }],
  };
  const messageKey = queryKeys.message(accountId, messageId);
  const thread = queryKeys.thread(accountId, threadId, "alias");

  it("only falls back to the owner of the cached query when a search result omits it", () => {
    const qc = new QueryClient();
    const local = { ...work, accountId: undefined, threadId: "local" };
    qc.setQueryData(queryKeys.search("personal", "text"), { pages: [{ messages: [local] }] });
    qc.setQueryData(queryKeys.combinedMessages([]), { pages: [{ messages: [local] }] });
    expect(findCachedThreadId(qc, "work", messageId)).toBeNull();
    expect(findCachedThreadId(qc, "personal", messageId)).toBe("local");
    qc.setQueryData(["gmail-search", "remote", "text", "personal,work"], {
      pages: [{ messages: [{ ...work, threadId: "work-thread" }] }],
    });
    expect(findCachedThreadId(qc, "work", messageId)).toBe("work-thread");
    qc.clear();
  });

  it("hydrates a missing alias thread and leaves other representations alone", () => {
    const qc = new QueryClient();
    warmListCache(qc, batch, "alias");
    expect(qc.getQueryData(messageKey)).toEqual(detail);
    expect(qc.getQueryData(thread)).toEqual([work]);
    expect(qc.getQueryData(queryKeys.thread(accountId, threadId))).toBeUndefined();
    expect(qc.getQueryData(queryKeys.message("personal", messageId))).toBeUndefined();
    qc.clear();
  });

  it("cannot overwrite a selected message or a pending full thread fetch", async () => {
    const qc = new QueryClient();
    qc.setQueryData(messageKey, { ...detail, bodyText: "new" });
    const answers = [{ ...work, subject: "new" }];
    const pending = qc.fetchQuery({ queryKey: thread, queryFn: async () => answers });
    warmListCache(qc, batch, "alias");
    expect(qc.getQueryData(messageKey)).toMatchObject({ bodyText: "new" });
    expect(qc.getQueryData(thread)).toBeUndefined();
    await pending;
    warmListCache(qc, batch, "alias");
    expect(qc.getQueryData(thread)).toEqual(answers);
    qc.clear();
  });
});
