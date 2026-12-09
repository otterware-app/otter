import { ipc, task } from "../bridge.ts";
import { count, track, trackSetting, type ConnectFailure, type MailProvider } from "../usage.ts";
import type { AliasMailbox, ImapSettings, ResourceKind } from "@otter/contracts";
import type { NotificationConnection } from "@otter/contracts/relay";
import type { AgentNotificationsMode } from "../agents/api.ts";
import type {
  ComposeAttachment,
  ContactSuggestion,
  MailAccount,
  MailLabel,
  MessageSummary,
  MessageDetail,
  SyncStatus,
  CombinedRule,
} from "./types.ts";

export type ListMessagesParams = {
  accountId: string;
  labelIds?: string[];
  alias?: string;
  pageToken?: string;
  maxResults?: number;
};

export type ListMessagesResult = {
  messages: MessageSummary[];
  nextPageToken?: string;
};

export type SearchMessagesParams = {
  q: string;
  accountId?: string;
  labelId?: string;
  rules?: CombinedRule[];
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
  pageToken?: string;
  maxResults?: number;
};

export type ListCombinedMessagesParams = {
  rules: CombinedRule[];
  pageToken?: string;
  maxResults?: number;
};

export type CombinedCounts = { total: number; unread: number };

export type MailSearchResult = {
  messages: MessageSummary[];
  cursors?: Record<string, string | null>;
  estimate: number;
  offline?: boolean;
  /** Mailboxes whose search failed, left out of the results. */
  failed?: string[];
};

export type ModifyMessageParams = {
  accountId: string;
  messageId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
};

export type ModifyThreadParams = {
  accountId: string;
  threadId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
  /** The folder the list it was moved from shows (`actedFrom`). */
  from?: string;
};

export type GetThreadOptions = {
  hydrate?: boolean;
  fullThread?: boolean;
  messageId?: string;
};

export type SendMessageParams = {
  scheduledAt?: number;
  accountId: string;
  /** One of the mailbox's addresses (its own or `sendAs`); absent: its own. */
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  replyToMessageId?: string;
  attachments?: ComposeAttachment[];
  /** The composer's autosave session and draft: that draft is what's sent. */
  sessionKey?: string;
  draftId?: string;
};

export type SaveDraftParams = {
  accountId: string;
  draftId?: string;
  /** Stable per composer: the backend serializes its saves and remembers its
      draft id, so a timed-out first save never leads to a duplicate draft. */
  sessionKey?: string;
  /** The draft version this edit is based on: the backend refuses to
      overwrite a newer one (changed elsewhere) and reports a conflict. */
  expectMessageId?: string;
  expectRevision?: string;
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  attachments?: ComposeAttachment[];
};

export type SaveDraftResult =
  | { draftId: string; messageId?: string; threadId?: string; revision?: string }
  /** Edited elsewhere since `expectMessageId`: nothing was saved. */
  | { conflict: true; draftId: string; messageId: string; revision?: string }
  /** Sent or deleted elsewhere: nothing was saved. */
  | { gone: true; draftId: string };

export type GetAttachmentParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
  filename: string;
  mimeType: string;
};

export type GetAttachmentResult = { saved: boolean };

export type GetAttachmentDataParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
};

export type PickAttachmentsResult = { attachments: ComposeAttachment[]; error?: string };

export type AttachmentFileParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
  filename: string;
};

export type UpdateAccountParams = {
  accountId: string;
  displayName?: string;
  color?: string;
  customPicture?: string;
  /** One alias mailbox's picture; "" removes it. */
  aliasPicture?: { address: string; picture: string };
  signature?: string;
  /** The IMAP mailbox's other addresses it sends from (`capabilities.sendAs === "device"`). */
  sendAs?: string[];
  aliasMailboxes?: AliasMailbox[];
};

export type NotificationsMode = "off" | "inbox" | "all";

export type SyncSettings = {
  syncIntervalSeconds: number;
  notificationsMode: NotificationsMode;
  agentNotificationsMode: AgentNotificationsMode;
  calendarReminders: boolean;
  calendarMenuBar: boolean;
  calendarMenuBarHours: number;
  launchAtLogin: boolean;
  dockBadgeEnabled: boolean;
  errorReports: boolean;
  usageAnalytics: boolean | null;
};

export type AddImapAccountParams = {
  email: string;
  name?: string;
  password: string;
  imap: ImapSettings;
};

const syncing = new Set<string>();

async function added<T>(provider: MailProvider, adding: Promise<T>): Promise<T> {
  try {
    const account = await adding;
    if (account) track("mailbox_added", { provider });
    else track("mailbox_connect_failed", { provider, reason: "cancelled" });
    return account;
  } catch (error) {
    track("mailbox_connect_failed", { provider, reason: connectFailure(error) });
    throw error;
  }
}

// In order: an OAuth wrapper's "sign-in failed: access_denied" is a cancel, and a network error
// it wraps is the network's.
const FAILURES: [ConnectFailure, RegExp][] = [
  ["duplicate", /already added/i],
  ["invalid", /isn't an email address|is required/i],
  ["cancelled", /access_denied|cancel/i],
  ["network", /network|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|fetch|offline|certificate|TLS|SSL/i],
  ["auth", /auth|password|credential|log ?in|invalid_grant|denied|consent/i],
];

function connectFailure(error: unknown): ConnectFailure {
  const message = error instanceof Error ? error.message : String(error);
  return FAILURES.find(([, pattern]) => pattern.test(message))?.[0] ?? "other";
}

/** Labels the mail service keeps, beside the user's own. */
const SYSTEM_LABELS = new Set([
  "INBOX",
  "UNREAD",
  "STARRED",
  "IMPORTANT",
  "SPAM",
  "TRASH",
  "SENT",
  "DRAFT",
  "ARCHIVE",
  "SNOOZED",
]);

function countModify({
  addLabelIds = [],
  removeLabelIds = [],
}: {
  addLabelIds?: string[];
  removeLabelIds?: string[];
}): void {
  // Archive takes mail out of the inbox without putting it anywhere (core lands it in the
  // Archive folder where there is one); a move or Junk adds where it goes.
  if (
    (removeLabelIds.includes("INBOX") && addLabelIds.length === 0) ||
    addLabelIds.includes("ARCHIVE")
  )
    count("archived");
  if (addLabelIds.includes("STARRED")) count("starred");
  if (addLabelIds.some((id) => !SYSTEM_LABELS.has(id))) count("labelled");
}

const signInParams = (email?: string, services?: ResourceKind[]) =>
  email || services
    ? { ...(email ? { email } : {}), ...(services ? { services } : {}) }
    : undefined;

export const mailApi = {
  notificationConnections: (): Promise<{
    connections: NotificationConnection[];
    providers: Record<string, boolean>;
  }> => ipc("otter:notificationConnections"),
  connectNotifications: (accountId: string): Promise<{ url: string } | { connected: true }> =>
    ipc("otter:connectNotifications", { accountId }),
  disconnectNotifications: (accountId: string): Promise<void> =>
    ipc("otter:disconnectNotifications", { accountId }),
  listAccounts: (): Promise<MailAccount[]> => ipc("gmail:listAccounts"),

  /** `services`: what to ask Google for (absent: every service, or what the account has). */
  addAccount: (email?: string, services?: ResourceKind[]): Promise<MailAccount | null> =>
    added("gmail", ipc("gmail:addAccount", signInParams(email, services))),
  refreshSignatures: (): Promise<void> => ipc("gmail:refreshSignatures"),
  cancelAddAccount: (): Promise<void> => ipc("gmail:cancelAddAccount"),
  addOutlookAccount: (email?: string, services?: ResourceKind[]): Promise<MailAccount | null> =>
    added("outlook", ipc("gmail:addOutlookAccount", signInParams(email, services))),
  mailProviders: (): Promise<{ outlook: boolean }> => ipc("gmail:mailProviders"),

  discoverImap: (email: string): Promise<ImapSettings | null> =>
    ipc("gmail:discoverImap", { email }),
  addImapAccount: (params: AddImapAccountParams): Promise<MailAccount> =>
    added("imap", ipc("gmail:addImapAccount", params)),
  signInImap: (accountId: string, password: string): Promise<void> =>
    ipc("gmail:signInImap", { accountId, password }),

  removeAccount: async (accountId: string): Promise<{ ok: boolean }> => {
    const accounts = await mailApi.listAccounts().catch(() => []);
    const removed = await ipc<{ ok: boolean }>("gmail:removeAccount", { accountId });
    const account = accounts.find((a) => a.id === accountId);
    if (removed.ok && account) track("mailbox_removed", { provider: account.provider ?? "gmail" });
    return removed;
  },

  updateAccount: (params: UpdateAccountParams): Promise<MailAccount> =>
    ipc("gmail:updateAccount", params),

  suggestSendAs: (accountId: string): Promise<string[]> =>
    ipc("gmail:suggestSendAs", { accountId }),

  listLabels: (accountId: string, alias?: string): Promise<MailLabel[]> =>
    ipc("gmail:listLabels", { accountId, alias }),

  createLabel: (accountId: string, name: string): Promise<MailLabel> =>
    ipc("gmail:createLabel", { accountId, name }),

  updateLabel: (params: {
    accountId: string;
    labelId: string;
    name?: string;
    color?: { backgroundColor: string; textColor: string };
  }): Promise<{ ok: boolean }> => ipc("gmail:updateLabel", params),

  deleteLabel: (accountId: string, labelId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:deleteLabel", { accountId, labelId }),

  listMessages: (params: ListMessagesParams): Promise<ListMessagesResult> =>
    ipc("gmail:listMessages", params),

  listCombinedMessages: (params: ListCombinedMessagesParams): Promise<ListMessagesResult> =>
    ipc("gmail:listCombinedMessages", params),

  gmailSearch: (params: {
    q: string;
    accountIds: string[];
    cursors?: Record<string, string | null>;
    localOnly?: boolean;
  }): Promise<MailSearchResult> =>
    params.localOnly ? ipc("gmail:search", params) : task("gmail:search", params),

  searchMessages: (params: SearchMessagesParams): Promise<ListMessagesResult> =>
    ipc("gmail:searchMessages", params),

  countCombinedMessages: (params: { rules: CombinedRule[] }): Promise<CombinedCounts> =>
    ipc("gmail:countCombinedMessages", params),

  /** Local-only batch lookup of cached message details & threads (never hits the network). */
  getCachedMessages: (params: {
    items: Array<{ accountId: string; messageId: string; threadId?: string }>;
    alias?: string;
  }): Promise<{
    messages: Array<{ accountId: string; messageId: string; detail: MessageDetail }>;
    threads: Array<{ accountId: string; threadId: string; messages: MessageSummary[] }>;
  }> => ipc("gmail:getCachedMessages", params),

  /** Its labels in this device's cache, never asking the mailbox; null: not in the cache. */
  getCachedLabelIds: (accountId: string, messageId: string): Promise<string[] | null> =>
    ipc("gmail:getCachedLabelIds", { accountId, messageId }),

  /** null: the mailbox no longer has it. */
  getMessage: (
    accountId: string,
    messageId: string,
    options?: { prefetch?: boolean },
  ): Promise<MessageDetail | null> =>
    ipc(
      "gmail:getMessage",
      options?.prefetch ? { accountId, messageId, prefetch: true } : { accountId, messageId },
    ),

  /** Where the conversation opens in its provider's web app; null: it has none. */
  getWebLink: (accountId: string, threadId: string, messageId: string): Promise<string | null> =>
    ipc("gmail:getWebLink", { accountId, threadId, messageId }),

  modifyMessage: (params: ModifyMessageParams): Promise<{ ok: boolean }> => {
    countModify(params);
    return ipc("gmail:modifyMessage", params);
  },

  trashMessage: (accountId: string, messageId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:trashMessage", { accountId, messageId }),

  getThread: (
    accountId: string,
    threadId: string,
    alias?: string,
    options?: GetThreadOptions,
  ): Promise<MessageSummary[]> =>
    ipc("gmail:getThread", {
      accountId,
      threadId,
      alias,
      ...(options?.hydrate ? { hydrate: true } : {}),
      ...(options?.fullThread ? { fullThread: true } : {}),
      ...(options?.messageId ? { messageId: options.messageId } : {}),
    }),

  modifyThread: (params: ModifyThreadParams): Promise<{ ok: boolean }> => {
    countModify(params);
    return ipc("gmail:modifyThread", params);
  },

  trashThread: (accountId: string, threadId: string, from?: string): Promise<{ ok: boolean }> => {
    count("trashed");
    return ipc("gmail:trashThread", { accountId, threadId, from });
  },

  discardThreadDrafts: (accountId: string, threadId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:discardThreadDrafts", { accountId, threadId }),

  untrashThread: (accountId: string, threadId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:untrashThread", { accountId, threadId }),

  untrashMessage: (accountId: string, messageId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:untrashMessage", { accountId, messageId }),

  deleteThreadsForever: (accountId: string, threadIds: string[]): Promise<{ ok: boolean }> =>
    ipc("gmail:deleteThreadsForever", { accountId, threadIds }),
  markLabelRead: (accountId: string, labelId: string): Promise<{ count: number }> =>
    ipc("gmail:markLabelRead", { accountId, labelId }),
  emptyFolder: (accountId: string, labelId: "SPAM" | "TRASH"): Promise<{ deleted: number }> =>
    task("gmail:emptyFolder", { accountId, labelId }),

  getUnsubscribe: (
    accountId: string,
    messageId: string,
    fromEmail: string,
  ): Promise<{
    method: "oneClick" | "mailto" | "web";
    target: string;
    unsubscribed: boolean;
  } | null> => ipc("gmail:getUnsubscribe", { accountId, messageId, fromEmail }),

  unsubscribe: (
    accountId: string,
    messageId: string,
  ): Promise<{ done: true } | { openUrl: string }> =>
    task("gmail:unsubscribe", { accountId, messageId }),

  listSchedules: (): Promise<import("@otter/contracts").MailSchedule[]> =>
    ipc("gmail:listSchedules"),
  cancelSchedule: (id: string): Promise<"cancelled" | "sent" | undefined> =>
    task("gmail:cancelSchedule", { id }),
  snoozeThread: async (accountId: string, threadId: string, dueAt: number): Promise<void> => {
    await task("gmail:snoozeThread", { accountId, threadId, dueAt });
    track("snooze");
  },
  sendMessage: async (
    params: SendMessageParams,
  ): Promise<{ ok: boolean; pending?: boolean; uncertain?: boolean }> => {
    const result = await (params.scheduledAt === undefined
      ? ipc<{ ok: boolean; pending?: boolean; uncertain?: boolean }>("gmail:sendMessage", params)
      : task<{ ok: boolean; pending?: boolean; uncertain?: boolean }>(
          "gmail:scheduleMessage",
          params,
        ));
    if (result.ok) track(params.scheduledAt === undefined ? "message_sent" : "send_scheduled");
    return result;
  },

  saveDraft: (params: SaveDraftParams): Promise<SaveDraftResult> => ipc("gmail:saveDraft", params),

  getDraftVersion: (
    accountId: string,
    draftId: string,
  ): Promise<{ messageId: string | null; revision?: string | null }> =>
    ipc("gmail:getDraftVersion", { accountId, draftId }),

  loadDraftVersion: (
    accountId: string,
    draftId: string,
    messageId: string,
  ): Promise<MessageDetail> => ipc("gmail:loadDraftVersion", { accountId, draftId, messageId }),

  deleteDraft: (accountId: string, draftId: string): Promise<{ ok: boolean }> =>
    ipc("gmail:deleteDraft", { accountId, draftId }),

  /** Deletes a composer's draft: by id when known, else whatever its session's
      saves created (even if that id never reached the renderer). */
  deleteSessionDraft: (
    accountId: string,
    sessionKey: string,
    draftId?: string,
  ): Promise<{ ok: boolean }> => ipc("gmail:deleteDraft", { accountId, sessionKey, draftId }),

  getDraftForMessage: (
    accountId: string,
    messageId: string,
    threadId?: string,
  ): Promise<{ draftId: string | null; gone?: true }> =>
    ipc("gmail:getDraftForMessage", { accountId, messageId, threadId }),

  getAttachment: (params: GetAttachmentParams): Promise<GetAttachmentResult> =>
    task("gmail:getAttachment", params),

  getAttachmentData: (params: GetAttachmentDataParams): Promise<{ base64: string; size: number }> =>
    task("gmail:getAttachmentData", params),

  openComposeAttachment: (params: { name: string; base64: string }): Promise<{ ok: boolean }> =>
    ipc("gmail:openComposeAttachment", params),

  proxyImage: (url: string): Promise<{ dataUrl: string | null }> =>
    ipc("gmail:proxyImage", { url }),

  openAttachment: (params: AttachmentFileParams): Promise<{ ok: boolean }> =>
    task("gmail:openAttachment", params),

  dragAttachment: (params: AttachmentFileParams): Promise<{ ok: boolean }> =>
    task("gmail:dragAttachment", params),

  pickAttachments: (existingBytes: number): Promise<PickAttachmentsResult> =>
    task("gmail:pickAttachments", { existingBytes }),

  suggestContacts: (params: { q: string; limit?: number }): Promise<ContactSuggestion[]> =>
    ipc("gmail:suggestContacts", params),

  syncAccount: (accountId: string): Promise<SyncStatus> => ipc("gmail:syncAccount", { accountId }),

  getSyncStatus: async (accountId: string): Promise<SyncStatus> => {
    const status = await ipc<SyncStatus>("gmail:getSyncStatus", { accountId });
    // Seen finishing here: a mailbox synced before the user agreed isn't a first sync.
    if (!status.fullSyncDone) syncing.add(accountId);
    else if (syncing.delete(accountId)) track("first_sync_done");
    return status;
  },

  getSenderAvatar: (accountId: string, email: string): Promise<{ dataUrl: string | null }> =>
    ipc("gmail:getSenderAvatar", { accountId, email }),

  getSyncSettings: (): Promise<SyncSettings> => ipc("settings:get"),

  setSyncSettings: (params: Partial<SyncSettings>): Promise<SyncSettings> => {
    for (const [key, value] of Object.entries(params)) trackSetting(key, value);
    return ipc("settings:set", params);
  },
};
