import type { MailAction } from "./mail-actions.tsx";

export function folderActions(label: string) {
  const bin = label === "TRASH" || label === "SPAM";
  const destructive = label === "DRAFT" ? "discard" : bin ? "delete" : "trash";
  return {
    bin,
    canRestore: bin || label === "ARCHIVE",
    canReportJunk: !bin && label !== "DRAFT",
    destructive,
    destructiveTitle:
      destructive === "discard"
        ? "Discard draft"
        : destructive === "delete"
          ? "Delete forever"
          : "Trash",
  } as const;
}

export const leavesList = new Set<MailAction>([
  "archive",
  "trash",
  "restore",
  "junk",
  "delete",
  "discard",
]);
