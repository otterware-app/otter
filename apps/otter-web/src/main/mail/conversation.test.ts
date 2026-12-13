import { describe, expect, it } from "vite-plus/test";
import type { MessageSummary } from "@otter/client/mail/types";
import {
  conversationRows,
  conversationSegments,
  initiallyExpanded,
  leavesList,
} from "./conversation";
import { labelEdit, rowTarget } from "./triage";

function row(id: string, ...labelIds: string[]): MessageSummary {
  return {
    id,
    accountId: "work",
    threadId: "thread",
    fromName: "",
    fromEmail: "",
    to: "",
    subject: id,
    snippet: "",
    date: new Date(2026, 3, 10, 10).getTime(),
    unread: labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    hasAttachments: false,
    labelIds,
  };
}

describe("conversation rows", () => {
  const opening = row("subject", "INBOX", "STARRED");
  const deleted = row("old", "TRASH");
  const discarded = row("discarded", "TRASH", "DRAFT");
  const reply = row("reply", "INBOX", "UNREAD");
  const draft = row("draft", "DRAFT");
  const thread = [opening, deleted, discarded, reply, draft];
  const inbox = { single: false, listLabelId: "INBOX", showDeleted: false };

  it("uses the first subject, replies to the latest sent row, and keeps drafts separate from trash", () => {
    const view = conversationRows(reply, thread, inbox);
    expect(view.rows).toEqual([opening, reply, draft]);
    expect(view.subject).toBe(opening.subject);
    expect(view.lastRow).toBe(reply);
    expect(view.deletedCount).toBe(1);
    expect(view.isFlagged).toBe(true);
    expect(view.isTrashed).toBe(false);
    expect(conversationRows(reply, thread, { ...inbox, showDeleted: true }).rows).toEqual([
      opening,
      deleted,
      reply,
      draft,
    ]);
  });

  it("reveals deleted search hits and threads with only deleted messages", () => {
    expect(conversationRows(deleted, thread, inbox).rows).not.toContain(deleted);
    expect(conversationRows(deleted, thread, { ...inbox, listLabelId: null }).rows).toContain(
      deleted,
    );
    expect(conversationRows(deleted, thread, { ...inbox, listLabelId: "TRASH" }).isTrashed).toBe(
      true,
    );
    const trash = conversationRows(deleted, [deleted, discarded], inbox);
    expect(trash.rows).toEqual([deleted]);
    expect(trash.isTrashed).toBe(true);
  });

  it("targets just the focused message, including while its thread is loading", () => {
    for (const messages of [thread, []]) {
      const view = conversationRows(reply, messages, { ...inbox, single: true });
      expect(view.rows).toEqual([reply]);
      expect(view.subject).toBe(reply.subject);
      expect(view.isThread).toBe(false);
      expect(view.isFlagged).toBe(false);
      expect(view.isUnread).toBe(true);
    }
  });

  it("advances only when the last remaining member of the current list leaves", () => {
    expect(leavesList(opening, thread, "INBOX", false)).toBe(false);
    expect(leavesList(opening, [opening, row("trashed", "INBOX", "TRASH")], "INBOX", false)).toBe(
      true,
    );
    expect(leavesList(reply, thread, null, false)).toBe(false);
    expect(leavesList(reply, thread, null, true)).toBe(true);
  });

  it("opens the selected, unread and last rows and never folds across day boundaries", () => {
    expect([...initiallyExpanded(thread, opening.id)]).toEqual([opening.id, reply.id, draft.id]);
    expect([...initiallyExpanded(thread)]).toEqual([draft.id]);
    const tomorrow = { ...reply, date: new Date(2026, 3, 11, 0).getTime() };
    expect(
      conversationSegments([opening, deleted, tomorrow, draft], new Set([draft.id]), true),
    ).toEqual([
      { kind: "day", timestamp: opening.date },
      { kind: "closed", messages: [opening, deleted] },
      { kind: "day", timestamp: tomorrow.date },
      { kind: "closed", messages: [tomorrow] },
      { kind: "day", timestamp: draft.date },
      { kind: "open", message: draft },
    ]);
    expect(conversationSegments([opening], new Set(), true).at(-1)?.kind).toBe("open");
    expect(conversationSegments([opening], new Set(), false).at(-1)?.kind).toBe("closed");
  });
});

describe("mail triage", () => {
  const target = rowTarget(row("selected"), "fallback", "Projects");
  const message = { accountId: "work", messageId: "selected" };
  const thread = { accountId: "work", threadId: "thread" };
  it("sets a marker on one message and clears it on the whole thread", () => {
    expect(labelEdit(target, "flag")).toEqual({ ...message, addLabelIds: ["STARRED"] });
    expect(labelEdit(target, "unflag")).toEqual({ ...thread, removeLabelIds: ["STARRED"] });
    expect(labelEdit(target, "unread")).toEqual({ ...message, addLabelIds: ["UNREAD"] });
    expect(labelEdit(target, "read")).toEqual({ ...thread, removeLabelIds: ["UNREAD"] });
  });
  it("uses the displayed folder for moves and the owner for a message in a combined inbox", () => {
    expect(labelEdit(target, { archiveFrom: "Projects" })).toEqual({
      ...thread,
      removeLabelIds: ["Projects"],
      from: "Projects",
    });
    expect(labelEdit(target, "junk")).toEqual({
      ...thread,
      addLabelIds: ["SPAM"],
      removeLabelIds: ["INBOX"],
      from: "Projects",
    });
    expect(labelEdit(target, "notJunk")).toEqual({
      ...thread,
      addLabelIds: ["INBOX"],
      removeLabelIds: ["SPAM"],
      from: "Projects",
    });
  });
  it("always scopes edits to a single focused message", () => {
    expect(labelEdit(message, "read")).toEqual({ ...message, removeLabelIds: ["UNREAD"] });
    expect(labelEdit(message, "unflag")).toEqual({ ...message, removeLabelIds: ["STARRED"] });
    expect(labelEdit(message, "inbox")).toEqual({ ...message, addLabelIds: ["INBOX"] });
  });
});
