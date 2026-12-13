import { CUSTOM_MAILBOX_FOLDERS } from "@otter/client/mail/custom-mailboxes";
import type { MailLabel } from "@otter/client/mail/types";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  GMAIL_CAPABILITIES,
  IMAP_CAPABILITIES,
  OUTLOOK_CAPABILITIES,
  type MailCapabilities,
} from "@otter/contracts";
import { accountFolders, combinedFolders, folderKeyDown, folderMenu } from "./folders";
import { labelSections } from "./label-sections";

const system = (id: string, unread = 0, total = 0): MailLabel => ({
  id,
  name: id,
  type: "system",
  unread,
  total,
});
const layout = { order: [], visibility: {} };

describe("mailbox folders", () => {
  it("uses virtual All Mail for labels and keeps Archive until an IMAP server creates it", () => {
    const labels = [system("INBOX"), system("STARRED"), system("IMPORTANT")];
    const gmail = accountFolders(labels, GMAIL_CAPABILITIES, layout, "");
    expect(gmail.map((row) => row.name)).toEqual(["Inbox", "Starred", "Important", "All Mail"]);
    expect(gmail.find((row) => row.id === "IMPORTANT")?.visible).toBe(false);
    for (const capabilities of [IMAP_CAPABILITIES, OUTLOOK_CAPABILITIES]) {
      const account = accountFolders(labels, capabilities, layout, "");
      expect(account.map((row) => row.name)).toEqual(["Inbox", "Flagged", "Archive"]);
    }
  });

  it("shows a selected hidden folder, counts every draft and keeps empty Junk under More", () => {
    const labels = [system("DRAFT", 0, 3), system("SPAM", 0, 12), system("TRASH")];
    const folders = accountFolders(
      labels,
      GMAIL_CAPABILITIES,
      { order: ["TRASH", "DRAFT", "TRASH", "obsolete"], visibility: { TRASH: "never" } },
      "TRASH",
    );
    expect(folders.filter((folder) => folder.visible).map((folder) => folder.id)).toEqual([
      "TRASH",
      "DRAFT",
      "ALL_MAIL",
    ]);
    expect(folders.find((folder) => folder.id === "DRAFT")?.count).toBe(3);
    expect(folders.find((folder) => folder.id === "SPAM")).toMatchObject({
      name: "Junk",
      visible: false,
      count: 0,
    });
  });

  it("preserves combined counts after reordering and uses Flagged only for all-flagged mailboxes", () => {
    const counts = CUSTOM_MAILBOX_FOLDERS.map((id) => ({
      total: id === "DRAFT" ? 7 : 10,
      unread: id === "INBOX" ? 2 : 1,
    }));
    const member = (capabilities: MailCapabilities) => ({
      account: { id: "one", name: "One", email: "one@example.com", capabilities },
    });
    const combined = combinedFolders(
      [member(IMAP_CAPABILITIES)],
      counts,
      { order: ["DRAFT", "INBOX"], visibility: {} },
      "",
    );
    expect(combined.find((folder) => folder.id === "DRAFT")?.count).toBe(7);
    expect(combined.find((folder) => folder.id === "INBOX")?.count).toBe(2);
    expect(combined.find((folder) => folder.id === "STARRED")?.name).toBe("Flagged");
    const mixed = combinedFolders(
      [member(IMAP_CAPABILITIES), member(GMAIL_CAPABILITIES)],
      counts,
      layout,
      "",
    );
    expect(mixed.find((folder) => folder.id === "STARRED")?.name).toBe("Starred");
  });

  it("never offers account-wide writes in an alias or combined mailbox", () => {
    for (const id of ["INBOX", "SPAM", "TRASH"]) {
      expect(folderMenu("alias", id)).toEqual({ open: true, markRead: false, empty: null });
      expect(folderMenu("custom", id)).toEqual({ open: false, markRead: false, empty: null });
    }
    expect(folderMenu("account", "SPAM")).toEqual({ open: true, markRead: true, empty: "SPAM" });
    expect(folderMenu("account", "DRAFT").markRead).toBe(false);
    expect(folderMenu("account", "ALL_MAIL").markRead).toBe(false);
  });
});

describe("user folders", () => {
  it("nests labels with missing parents, but keeps category slashes literal and flat", () => {
    const label = (id: string, name: string): MailLabel => ({ id, name, type: "user" });
    const user = label("folder:1", "Projects/One");
    const category = label("category:1", "Work/Urgent");
    const [folders, categories] = labelSections(
      [system("INBOX"), category, user],
      OUTLOOK_CAPABILITIES,
    );
    expect(folders).toMatchObject({
      title: "Folders",
      create: false,
      nested: true,
      nodes: [{ segment: "Projects", children: [{ label: user }] }],
    });
    expect(categories).toMatchObject({
      title: "Categories",
      create: true,
      nested: false,
      nodes: [{ segment: "Work/Urgent", children: [] }],
    });
    expect(labelSections([], IMAP_CAPABILITIES)[0]?.title).toBe("Folders");
    expect(labelSections([], GMAIL_CAPABILITIES)[0]?.title).toBe("Labels");
  });

  it("keeps Enter and Space local while preserving native activation and modified shortcuts", () => {
    const stopPropagation = vi.fn();
    const preventDefault = vi.fn();
    const setOpen = vi.fn();
    const press = (key: string, altKey = false) => {
      const event: Partial<React.KeyboardEvent<HTMLButtonElement>> = {
        key,
        altKey,
        nativeEvent: { isComposing: false } as KeyboardEvent,
        stopPropagation,
        preventDefault,
      };
      folderKeyDown(event as React.KeyboardEvent<HTMLButtonElement>, setOpen);
    };
    press("Enter");
    press(" ");
    press("ArrowRight", true);
    expect(stopPropagation).toHaveBeenCalledTimes(2);
    expect(preventDefault).not.toHaveBeenCalled();
    press("ArrowRight");
    press("ArrowLeft");
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(setOpen.mock.calls).toEqual([[true], [false]]);
  });
});
