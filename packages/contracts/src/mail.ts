export type MailProviderKind = "gmail" | "imap" | "outlook";

export interface MailServer {
  host: string;
  port: number;
  security: "tls" | "starttls";
}

/**
 * Where an IMAP mailbox lives. It follows the Otter account to every device;
 * the password never does. Each device asks for it once and keeps it in its
 * own secret store.
 */
export interface ImapSettings {
  username: string;
  imap: MailServer;
  smtp: MailServer;
}

/** A password or TLS mode change keeps the same mailbox. Server names ignore case. */
export function imapMailboxKey({ username, imap, smtp }: ImapSettings): string {
  return JSON.stringify([
    username,
    imap.host.toLowerCase(),
    imap.port,
    smtp.host.toLowerCase(),
    smtp.port,
  ]);
}

export function mailboxPrincipal({
  id,
  imap,
  sharedVia,
}: {
  id: string;
  imap?: ImapSettings;
  sharedVia?: string;
}) {
  if (sharedVia) return JSON.stringify([id, sharedVia]);
  return imap ? JSON.stringify([id, imapMailboxKey(imap)]) : undefined;
}

export interface MailCapabilities {
  sharing?: "mailboxes" | "folders";
  categories: boolean;
  multipleLabels: boolean;
  foldersAndCategories?: boolean;
  /**
   * Archive is a folder of its own (Outlook, IMAP): archived mail carries
   * ARCHIVE. Without it (Gmail), archived mail just lacks INBOX: it's in All Mail.
   */
  archiveFolder?: boolean;
  /** Gmail's stars: STARRED is the Starred folder. Without it (Outlook, IMAP), it's their Flagged. */
  stars?: boolean;
  labelColors: boolean;
  /** Signatures kept by the server (Gmail's settings) rather than on this device. */
  serverSignatures: boolean;
  /** Invitations answered in the calendar (Google Calendar, Outlook's) rather than by email reply. */
  calendar: boolean;
  /** New mail arrives by push through the relay (Gmail, Outlook); otherwise the device watches itself. */
  relayPush: boolean;
  /** The server holds scheduled mail and sends it on time, with Otter closed (Outlook); otherwise this device sends it. */
  serverScheduledSend?: boolean;
  /**
   * Other addresses it sends from (aliases, a custom domain's): read from the server's settings
   * (Gmail's send-as), or entered in Settings and synced (IMAP). Absent: only its own address.
   */
  sendAs?: "server" | "device";
}

/**
 * One of an IMAP mailbox's `sendAs` addresses with a mailbox of its own. Its id (routes,
 * `mail:mailboxes`, notifications) is its address lower-cased. Synced in its parent's
 * `MailboxRecord` (agent-sync.ts).
 */
export interface AliasMailbox {
  address: string;
  name?: string;
  color?: string;
  signature?: string;
}

/** Stored entries can outlive their address in `sendAs`, or be added as a mailbox since. */
export function validAliasMailboxes(
  account: { sendAs?: string[]; aliasMailboxes?: AliasMailbox[] },
  mailboxes: string[],
): AliasMailbox[] {
  const sendAs = new Set((account.sendAs ?? []).map((a) => a.toLowerCase()));
  const own = new Set(mailboxes.map((a) => a.toLowerCase()));
  return (account.aliasMailboxes ?? []).filter((alias) => {
    const address = alias.address.toLowerCase();
    return sendAs.has(address) && !own.has(address);
  });
}

/** Defaults to the local part, capitalized: me@ → "Me". */
export function aliasMailboxName(alias: Pick<AliasMailbox, "address" | "name">): string {
  const local = alias.address.split("@")[0] ?? alias.address;
  return alias.name?.trim() || local.charAt(0).toUpperCase() + local.slice(1);
}

export const GMAIL_CAPABILITIES: MailCapabilities = {
  stars: true,
  categories: true,
  multipleLabels: true,
  labelColors: true,
  serverSignatures: true,
  calendar: true,
  relayPush: true,
  sendAs: "server",
};

/**
 * Outlook: categories are its labels (several per message, colored), folders
 * move mail; signatures stay on the device (Graph doesn't expose Outlook's).
 */
export const OUTLOOK_CAPABILITIES: MailCapabilities = {
  sharing: "mailboxes",
  foldersAndCategories: true,
  archiveFolder: true,
  categories: false,
  multipleLabels: true,
  labelColors: true,
  serverSignatures: false,
  calendar: true,
  relayPush: true,
  serverScheduledSend: true,
};

export const IMAP_CAPABILITIES: MailCapabilities = {
  archiveFolder: true,
  categories: false,
  multipleLabels: false,
  labelColors: false,
  serverSignatures: false,
  calendar: false,
  relayPush: false,
  sendAs: "device",
};

export const ARCHIVE_LABEL_ID = "ARCHIVE";

export const SNOOZED_LABEL_ID = "SNOOZED";

/** Labels that say how a message is rather than where it is: flags, and Outlook's categories. */
export const isFolderLabel = (id: string) =>
  !["UNREAD", "STARRED", "IMPORTANT"].includes(id) && !id.startsWith("category:");

/** Folders mail leaves for the Archive: the inbox and the user's own (not Sent, Junk, …). */
const archivesFrom = (id: string) =>
  isFolderLabel(id) &&
  !["SENT", "DRAFT", "SPAM", "TRASH", ARCHIVE_LABEL_ID, SNOOZED_LABEL_ID].includes(id);

export type Landing = { archiveFolder?: boolean; thread?: boolean };

/**
 * A label change as it lands on a message carrying `labelIds`. Where Archive
 * is a folder (`archiveFolder`), a message sits in one folder, as the servers
 * have it (outlook/writes.ts, imap/writes.ts): taken out of the inbox or one
 * of the user's folders into none, it lands in the Archive; put in another
 * folder, it leaves it; and a conversation's own mail (Sent, Drafts) stays put
 * when the conversation moves anywhere but Trash. The cache and the lists
 * show that before the server answers. Elsewhere (Gmail) a change lands as it is.
 */
export function landLabelChange(
  labelIds: readonly string[],
  add: readonly string[],
  remove: readonly string[],
  { archiveFolder, thread }: Landing = {},
): { add: string[]; remove: string[] } {
  const change = { add: [...add], remove: [...remove] };
  if (!archiveFolder) return change;
  if (add.some((id) => id !== ARCHIVE_LABEL_ID && isFolderLabel(id))) {
    if (
      thread &&
      !add.includes("TRASH") &&
      labelIds.some((id) => id === "SENT" || id === "DRAFT")
    ) {
      change.add = change.add.filter((id) => !isFolderLabel(id));
    } else if (!change.remove.includes(ARCHIVE_LABEL_ID)) {
      change.remove.push(ARCHIVE_LABEL_ID);
    }
    return change;
  }
  const left = labelIds.filter((id) => !remove.includes(id));
  if (
    remove.some((id) => labelIds.includes(id) && archivesFrom(id)) &&
    ![...left, ...add].some(isFolderLabel)
  ) {
    change.add.push(ARCHIVE_LABEL_ID);
  }
  return change;
}

/**
 * Whether a change made on a whole conversation takes one of its messages (carrying
 * `labelIds`) where Archive is a folder (Outlook, IMAP). As in Outlook, a move made from a
 * folder (`from`) takes only what's in that folder. Otherwise (read, flags and categories,
 * or a move from Flagged, a category, search or an agent) it takes the conversation as it's
 * listed: all but what's in Trash or Junk, unless it takes it out of there. A draft in Trash
 * was discarded: restoring its conversation leaves it there.
 */
export function inThreadChange(
  labelIds: readonly string[],
  add: readonly string[],
  remove: readonly string[],
  from?: string,
): boolean {
  if (from && [...add, ...remove].some(isFolderLabel)) return labelIds.includes(from);
  const bin = labelIds.find((id) => id === "TRASH" || id === "SPAM");
  return !bin || (remove.includes(bin) && !labelIds.includes("DRAFT"));
}

export type MailSchedule = {
  id: string;
  accountId: string;
  kind: "send" | "snooze";
  dueAt: number;
  state: "pending" | "running" | "failed";
  subject: string;
  threadId: string | null;
  error: string | null;
  onServer: boolean;
};
