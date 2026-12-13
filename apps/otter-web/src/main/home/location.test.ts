import { describe, expect, it } from "vite-plus/test";
import { CHATS_SPACE, workspaceSpace } from "@otter/client/places";
import { locationHref, nextLocation, type MailLoc } from "./location";

const open: MailLoc = {
  mailbox: "combined",
  label: "INBOX",
  messageId: "shared",
  account: "work@demo.com",
  focusId: "reply",
};

describe("home navigation", () => {
  it("keeps the reader and focused reply when returning from another screen", () => {
    expect(nextLocation(open, {})).toEqual(open);
    expect(locationHref(open)).toBe(
      "/mail/combined/INBOX/shared?account=work@demo.com&message=reply",
    );
    const conversation = nextLocation(open, { focusId: null })!;
    expect(locationHref(conversation)).toBe("/mail/combined/INBOX/shared?account=work@demo.com");
  });
  it("never carries an old owner or reply into another item with the same id", () => {
    expect(nextLocation(open, { account: "personal@demo.com" })?.focusId).toBeNull();
    expect(nextLocation(open, { mailbox: "personal", messageId: open.messageId })).toMatchObject({
      account: null,
      focusId: null,
    });
    expect(nextLocation(open, { messageId: null })).toMatchObject({
      messageId: null,
      account: null,
      focusId: null,
    });
    expect(nextLocation(open, { messageId: "different" })).toMatchObject({
      account: null,
      focusId: null,
    });
  });
  it("opens a workspace with no mail and clears a task id when switching chats", () => {
    const location = nextLocation(null, {
      mailbox: workspaceSpace("drive"),
      label: "folder",
      messageId: "file",
    })!;
    expect(locationHref(location)).toBe("/drive/folder/file");
    expect(nextLocation(null, { label: "folder" })).toBeNull();
    const task = nextLocation(open, {
      mailbox: CHATS_SPACE,
      label: "scheduled",
      messageId: "task",
    })!;
    expect(locationHref(nextLocation(task, { label: "chat" })!)).toBe("/agents/chat");
  });
});
