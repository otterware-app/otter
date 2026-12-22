import { mail as mailOperations } from "../operations/mail.ts";
import { ARCHIVE_LABEL_ID } from "@otter/contracts";
import { ALL_MAIL_LABEL_ID, type MailAccount, type MailLabel } from "@otter/contracts/mail-model";

const LABEL_ALIASES = new Map(
  Object.entries({
    inbox: "INBOX",
    sent: "SENT",
    draft: "DRAFT",
    drafts: "DRAFT",
    spam: "SPAM",
    junk: "SPAM",
    trash: "TRASH",
    starred: "STARRED",
    unread: "UNREAD",
    important: "IMPORTANT",
    all: ALL_MAIL_LABEL_ID,
    "all mail": ALL_MAIL_LABEL_ID,
    archive: ALL_MAIL_LABEL_ID,
  }),
);

export const labelsOf = (account: MailAccount) =>
  mailOperations.listLabels({ accountId: account.id });

export function labelId(account: MailAccount, labels: MailLabel[], ref: string): string {
  const wanted = ref.trim().toLowerCase();
  if (wanted === "archive" && labels.some((l) => l.id === ARCHIVE_LABEL_ID)) {
    return ARCHIVE_LABEL_ID;
  }
  const alias = LABEL_ALIASES.get(wanted);
  if (alias) return alias;
  const found = labels.find(
    (l) => l.id.toLowerCase() === wanted || l.name.toLowerCase() === wanted,
  );
  if (found) return found.id;
  const names = labels.filter((l) => l.type === "user").map((l) => l.name);
  throw new Error(
    `No label "${ref}" in ${account.email}. Its labels: inbox, sent, drafts, spam, trash, starred, unread${names.length ? `, ${names.join(", ")}` : ""}.`,
  );
}

export const BODY_LIMIT = 30_000;

export function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n[… cut: ${text.length} characters]` : text;
}

export const ACCOUNT = {
  type: "string",
  description: "The mailbox, by address. Optional when there's only one.",
} as const;
