import { ARCHIVE_LABEL_ID } from "@otter/contracts";

import type { ActionSummary } from "./undo.ts";

type Summary = Omit<ActionSummary, "noun">;
type LabelRule = [edit: "add" | "remove", labelId: string, summary: Summary];

const ARCHIVED: Summary = { kind: "archive", verb: "Archived" };
const MOVED_TO_INBOX: Summary = { verb: "Moved", suffix: " to Inbox" };

const TRASH_AND_JUNK: LabelRule[] = [
  ["add", "TRASH", { kind: "trash", verb: "Moved", suffix: " to Trash" }],
  ["remove", "TRASH", { verb: "Restored", suffix: " from Trash" }],
  ["add", "SPAM", { verb: "Marked", suffix: " as junk" }],
  ["remove", "SPAM", { verb: "Marked", suffix: " as not junk" }],
];
const INBOX_AND_ARCHIVE: LabelRule[] = [
  ["add", "INBOX", MOVED_TO_INBOX],
  ["remove", "INBOX", ARCHIVED],
  ["add", ARCHIVE_LABEL_ID, ARCHIVED],
  ["remove", ARCHIVE_LABEL_ID, MOVED_TO_INBOX],
];
const FLAGS: LabelRule[] = [
  ["add", "STARRED", { verb: "Flagged" }],
  ["remove", "STARRED", { verb: "Unflagged" }],
  ["add", "UNREAD", { verb: "Marked", suffix: " as unread" }],
  ["remove", "UNREAD", { verb: "Marked", suffix: " as read" }],
  ["add", "IMPORTANT", { verb: "Marked", suffix: " as important" }],
  ["remove", "IMPORTANT", { verb: "Marked", suffix: " as not important" }],
];

export function summarizeLabelChange(
  add: string[],
  remove: string[],
  noun: ActionSummary["noun"],
  labelName: (labelId: string) => string | undefined,
  archiveFolder = false,
): ActionSummary {
  const edits = { add, remove };
  const quoted = (id: string) => `“${labelName(id) ?? id}”`;
  const isUserLabel = (id: string) => labelName(id) !== undefined;
  const systemLabel = (rules: LabelRule[]) =>
    rules.find(([edit, labelId]) => edits[edit].includes(labelId))?.[2];

  const addedUserLabel = (): Summary | undefined => {
    const label = add.find(isUserLabel);
    if (!label) return undefined;
    return remove.length > 0
      ? { verb: "Moved", suffix: ` to ${quoted(label)}` }
      : { verb: "Labeled", suffix: ` ${quoted(label)}` };
  };
  const removedUserLabel = (): Summary | undefined => {
    const label = remove.find(isUserLabel);
    if (!label) return undefined;
    const leftItsFolder = archiveFolder && !label.startsWith("category:");
    return leftItsFolder ? ARCHIVED : { verb: "Removed", suffix: ` from ${quoted(label)}` };
  };

  const summary = systemLabel(TRASH_AND_JUNK) ??
    addedUserLabel() ??
    systemLabel(INBOX_AND_ARCHIVE) ??
    removedUserLabel() ??
    systemLabel(FLAGS) ?? { verb: "Updated" };
  return { ...summary, noun };
}
