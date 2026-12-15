import type { MessageSummary } from "../../client/types.ts";
import { expect, it } from "vite-plus/test";

import { clearSubmittedSelection, listRows, mailboxMessages, toggle, unread } from "./rows.ts";

const first: MessageSummary = {
  id: "a",
  threadId: "one",
  fromEmail: "a@example.test",
  fromName: "Alice",
  to: "me@example.test",
  subject: "Monday",
  snippet: "One",
  date: new Date(2026, 0, 1, 12).getTime(),
  unread: false,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
};
const second = { ...first, id: "b", threadId: "two", threadUnread: true };

it("uses the thread's unread state and keeps untouched rows when days fold and unfold", () => {
  const prior = {
    ...first,
    id: "c",
    threadId: "three",
    date: new Date(2025, 11, 31, 12).getTime(),
  };
  const messages = [first, second, prior];
  const day = new Date(first.date).setHours(0, 0, 0, 0);
  const expanded = listRows(messages, new Set());
  expect(expanded[0]).toEqual({ day, count: 2, unread: 1, collapsed: false });
  expect(messages.filter(unread)).toEqual([second]);
  const collapsed = listRows(messages, new Set([day]));
  expect(collapsed).toHaveLength(3);
  expect(collapsed[0]).toEqual({ day, count: 2, unread: 1, collapsed: true });
  expect(collapsed[2]).toBe(expanded[4]);
  const flat = listRows(messages, null);
  expect(flat[0]).toBe(expanded[1]);
  expect(flat[2]).toBe(collapsed[2]);
});

it("groups each draft by its own day and preserves the other reply during recovery", () => {
  const a = { ...first, labelIds: ["DRAFT"] };
  const b = { ...a, id: "other", date: a.date + 86400000 };
  const pages = [{ messages: [b] }, { messages: [b, a] }];
  expect(listRows(mailboxMessages(pages), new Set())).toMatchObject([
    { count: 1 },
    { message: b },
    { count: 1 },
    { message: a },
  ]);
  expect(
    mailboxMessages(pages, [
      { anchor: { messageId: b.id, draftId: "saved", sessionKey: "session", revision: null } },
    ]),
  ).toEqual([a]);
});

it("shows a restored draft in place of its matching server message across pages", () => {
  const anchor = { messageId: second.id, draftId: "saved", sessionKey: "session", revision: null };
  const pages = [{ messages: [first] }, { messages: [second] }];
  expect(mailboxMessages(pages, [{ anchor }])).toEqual([first]);
  expect(mailboxMessages(pages, [{ anchor: { ...anchor, messageId: null } }])).toEqual([
    first,
    second,
  ]);
  expect(mailboxMessages(pages)).toEqual([first, second]);
});

it("never ends a later selection when a previous bulk action finishes", () => {
  const initial = toggle(null, first.threadId);
  const complete = clearSubmittedSelection(initial);
  const changed = toggle(initial, second.threadId);
  const reselected = toggle(changed, second.threadId);
  expect(complete(initial)).toBeNull();
  expect(complete(changed)).toBe(changed);
  expect(complete(reselected)).toBe(reselected);
  expect(complete(null)).toBeNull();
  expect(initial).toEqual(new Set([first.threadId]));
});
