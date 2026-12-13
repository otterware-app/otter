import type { MessageSummary } from "@otter/client/mail/types";
import { expect, it } from "vite-plus/test";

import { folderActions } from "../folder-actions.ts";
import { conversation, readKey, threadRequest, type ThreadTarget } from "./conversation.ts";
import { isImageSource, messageParts, tableWidthLimit, visibleFiles } from "./message-parts.ts";

it("treats fixed newsletter table widths as limits and leaves fluid widths alone", () => {
  expect(tableWidthLimit("480")).toBe("480px");
  expect(tableWidthLimit(" 612.5px ")).toBe("612.5px");
  for (const width of [null, "", "100%", "40em", "auto", "480px; display:none"])
    expect(tableWidthLimit(width)).toBeUndefined();
});

const first: MessageSummary = {
  id: "original",
  threadId: "t",
  fromEmail: "sender@example.test",
  fromName: "Sender",
  to: "me@example.test",
  subject: "Re: visit",
  snippet: "Earlier message",
  date: 1,
  unread: true,
  starred: true,
  labelIds: ["INBOX"],
  hasAttachments: false,
};
const latest = {
  ...first,
  id: "answer",
  threadId: "",
  labelIds: ["DRAFT"],
  starred: false,
  unread: false,
};

it("keeps the thread identity and aggregate flags when the last item is a draft", () => {
  const thread = conversation([first, latest], "t");
  expect(thread?.summary).toMatchObject({
    id: latest.id,
    threadId: "t",
    threadLabelIds: ["INBOX", "DRAFT"],
    threadUnread: true,
    threadStarred: true,
  });
  expect(thread?.replyTo).toBe(first);
  expect(conversation([latest], "t")?.replyTo).toBeUndefined();
  expect(conversation([], "t")).toBeNull();
});

it("waits for the notified message and reads again when it arrives after timeout or a repeat tap", () => {
  const target: ThreadTarget = {
    account: "a",
    thread: "t",
    label: "INBOX",
    message: latest.id,
    source: "notification",
    tap: "1",
  };
  expect(readKey(target, [first], true)).toBeUndefined();
  const partial = readKey(target, [first], false);
  expect(partial).toBeDefined();
  const hydrated = readKey(target, [first, latest], false);
  expect(hydrated).toBeDefined();
  expect(hydrated).not.toEqual(partial);
  expect(readKey(target, [first, latest], true)).toEqual(hydrated);
  expect(readKey({ ...target, tap: "2" }, [first, latest], false)).not.toEqual(hydrated);
  expect(readKey({ ...target, error: "signed-out" }, [first], false)).toBeUndefined();
  expect(readKey({ ...target, source: undefined }, [first], true)).toBe("t");
});

it("blocks a stale notification from hydrating a reused thread on a new login", () => {
  const target: ThreadTarget = {
    account: "alias",
    thread: "thread",
    message: "same-id",
    label: "INBOX",
    full: "1",
    source: "notification",
  };
  expect(threadRequest(target, "parent", true)).toBeNull();
  expect(threadRequest(target, undefined, false)).toBeNull();
  expect(threadRequest({ ...target, error: "signed-out" }, "parent", false)).toBeNull();
  expect(threadRequest(target, "parent", false)).toEqual({
    accountId: "parent",
    threadId: "thread",
    options: { hydrate: true, messageId: "same-id", fullThread: true },
  });
});

it("uses the same destructive action in lists and conversations", () => {
  expect(folderActions("SPAM")).toMatchObject({
    destructive: "delete",
    canRestore: true,
    canReportJunk: false,
  });
  expect(folderActions("TRASH").destructive).toBe("delete");
  expect(folderActions("DRAFT")).toMatchObject({ destructive: "discard", canReportJunk: false });
  expect(folderActions("ARCHIVE")).toMatchObject({ destructive: "trash", canRestore: true });
  expect(folderActions("INBOX")).toMatchObject({ destructive: "trash", canRestore: false });
});

it("inlines only referenced, displayable images with an exact content id", () => {
  const image = {
    id: "1",
    contentId: "<Photo-1>",
    mimeType: "image/jpeg",
    filename: "photo.jpg",
    size: 6,
  };
  const sharedPrefix = { ...image, id: "2", contentId: "photo" };
  const unsupported = { ...image, id: "3", contentId: "art", mimeType: "image/svg+xml" };
  const attachment = { ...image, id: "4", contentId: "file", mimeType: "application/pdf" };
  const attachments = [image, sharedPrefix, unsupported, attachment];
  const html = '<img SRC = "CID:photo-1"><img src="cid:art"><img src="cid:file">';
  const parts = messageParts({ attachments, bodyHtml: html });
  expect(parts).toEqual({
    inline: [{ file: image, cid: "photo-1" }],
    files: [sharedPrefix, unsupported, attachment],
  });
  expect(visibleFiles(parts, {})).toContain(image);
  expect(visibleFiles(parts, { "photo-1": "loaded" })).not.toContain(image);
  expect(messageParts({ attachments, bodyHtml: null }).files).toEqual(attachments);
  expect(isImageSource("file:///local")).toBe(false);
  expect(isImageSource("data:text/html;base64,ABCD")).toBe(false);
});
