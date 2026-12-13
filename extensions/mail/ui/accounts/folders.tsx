import type { ReactNode } from "react";
import {
  ArchiveIcon,
  InboxIcon,
  MailsIcon,
  StarIcon,
  FlagIcon,
  SendIcon,
  FileIcon,
  BookmarkIcon,
  ArchiveXIcon,
  Trash2Icon,
  ClockIcon,
} from "lucide-react";
import { CUSTOM_MAILBOX_FOLDERS, type CustomMember } from "../../client/custom-mailboxes.ts";
import type { MailLabel } from "../../client/types.ts";
import {
  folderName,
  ALL_MAIL_LABEL_ID,
  ARCHIVE_LABEL_ID,
  SNOOZED_LABEL_ID,
} from "../../client/label-names.ts";
import { capabilitiesOf } from "../../client/capabilities.ts";
import {
  arrangeFolders,
  visibilityOf,
  type FolderLayout,
} from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import type { SidebarFolder } from "@otter/otter-web/extension-kit/shell/customize-sidebar";
import { GMAIL_CAPABILITIES, type MailCapabilities } from "@otter/contracts";
import type { CombinedCounts } from "../../client/api.ts";

export const SYSTEM_ORDER = [
  "INBOX",
  "STARRED",
  SNOOZED_LABEL_ID,
  "SENT",
  "DRAFT",
  "IMPORTANT",
  ALL_MAIL_LABEL_ID,
  ARCHIVE_LABEL_ID,
  "SPAM",
  "TRASH",
];

const icons: Record<string, ReactNode> = {
  INBOX: <InboxIcon className="size-4" />,
  STARRED: <StarIcon className="size-4" />,
  SENT: <SendIcon className="size-4" />,
  DRAFT: <FileIcon className="size-4" />,
  IMPORTANT: <BookmarkIcon className="size-4" />,
  [ALL_MAIL_LABEL_ID]: <MailsIcon className="size-4" />,
  [ARCHIVE_LABEL_ID]: <ArchiveIcon className="size-4" />,
  [SNOOZED_LABEL_ID]: <ClockIcon className="size-4" />,
  SPAM: <ArchiveXIcon className="size-4" />,
  TRASH: <Trash2Icon className="size-4" />,
};

export type Folder = SidebarFolder & { count: number; visible: boolean };
export type FolderSource = "account" | "alias" | "custom";

export function folderMenu(source: FolderSource, id: string) {
  // Account-wide writes would affect mail that's invisible in an alias or combined mailbox.
  return {
    open: source !== "custom",
    markRead: source === "account" && id !== "DRAFT" && id !== ALL_MAIL_LABEL_ID,
    empty: source === "account" && (id === "SPAM" || id === "TRASH") ? id : null,
  } as const;
}

function rows(
  counts: Map<string, Partial<CombinedCounts>>,
  capabilities: MailCapabilities,
  layout: FolderLayout,
  selected: string,
): Folder[] {
  return arrangeFolders(SYSTEM_ORDER, [...new Set(layout.order)]).flatMap((id) => {
    const totals = counts.get(id);
    const name = folderName(id, capabilities);
    if (!totals || !name) return [];
    const icon =
      id === "STARRED" && !capabilities.stars ? <FlagIcon className="size-4" /> : icons[id];
    const count = (id === "DRAFT" ? totals.total : totals.unread) ?? 0;
    const visibility = visibilityOf(layout, id);
    const visible =
      selected === id || visibility === "always" || (visibility === "badged" && count > 0);
    return [{ id, name, icon, count, visible }];
  });
}

export function accountFolders(
  labels: MailLabel[],
  capabilities: MailCapabilities,
  layout: FolderLayout,
  selected: string,
) {
  const counts = new Map<string, Partial<CombinedCounts>>(labels.map((label) => [label.id, label]));
  if (!labels.length) {
    for (const id of SYSTEM_ORDER) counts.set(id, {});
  }
  if (!capabilities.categories) counts.delete("IMPORTANT");

  // All Mail is virtual, and an IMAP Archive can be created on first use.
  counts.delete(capabilities.archiveFolder ? ALL_MAIL_LABEL_ID : ARCHIVE_LABEL_ID);
  if (!capabilities.archiveFolder) counts.set(ALL_MAIL_LABEL_ID, {});
  else if (!counts.has(ARCHIVE_LABEL_ID)) counts.set(ARCHIVE_LABEL_ID, {});
  return rows(counts, capabilities, layout, selected);
}

export function combinedFolders(
  members: CustomMember[],
  counts: CombinedCounts[],
  layout: FolderLayout,
  selected: string,
) {
  const stars = !members.length || members.some((member) => capabilitiesOf(member.account).stars);
  return rows(
    new Map(CUSTOM_MAILBOX_FOLDERS.map((id, i) => [id, counts[i] ?? {}])),
    { ...GMAIL_CAPABILITIES, stars },
    layout,
    selected,
  );
}

export type FolderSelection = {
  selectedLabelId: string;
  onSelectLabel: (labelId: string) => void;
  depth?: number;
};

export function folderKeyDown(
  event: React.KeyboardEvent<HTMLButtonElement>,
  setOpen?: (open: boolean) => void,
) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.shiftKey ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return;
  if (event.key === "Enter" || event.key === " ") {
    // Let the button click, without also opening a conversation in the message list.
    event.stopPropagation();
  } else if (setOpen && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    setOpen(event.key === "ArrowRight");
  }
}
