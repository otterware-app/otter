import type {
  SendResult,
  ListMessagesParams,
  ListMessagesResult,
  SearchMessagesParams,
  ListCombinedMessagesParams,
  CombinedCounts,
  MailSearchResult,
  ModifyMessageParams,
  ModifyThreadParams,
  GetThreadOptions,
  SendMessageParams,
  SaveDraftParams,
  SaveDraftResult,
  GetAttachmentParams,
  GetAttachmentResult,
  GetAttachmentDataParams,
  PickAttachmentsResult,
  AttachmentFileParams,
  UpdateAccountParams,
  SyncSettings,
  SettingsPatch,
  AddImapAccountParams,
} from "@otter/contracts/mail-operations";
export type * from "@otter/contracts/mail-operations";
import { ipc } from "../bridge.ts";
import { count, track, trackSetting, type ConnectFailure, type MailProvider } from "../usage.ts";
import type { ImapSettings, ResourceKind } from "@otter/contracts";
import type { NotificationConnection } from "@otter/contracts/relay";
import type {
  ContactSuggestion,
  CombinedRule,
  MailAccount,
  MailLabel,
  MessageSummary,
  MessageDetail,
  SyncStatus,
} from "./types.ts";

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
    const removed = await ipc("gmail:removeAccount", { accountId });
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
  }): Promise<MailSearchResult> => ipc("gmail:search", params),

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
    ipc("gmail:emptyFolder", { accountId, labelId }),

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
    ipc("gmail:unsubscribe", { accountId, messageId }),

  listSchedules: (): Promise<import("@otter/contracts").MailSchedule[]> =>
    ipc("gmail:listSchedules"),
  cancelSchedule: (id: string): Promise<"cancelled" | "sent" | undefined> =>
    ipc("gmail:cancelSchedule", { id }),
  snoozeThread: async (accountId: string, threadId: string, dueAt: number): Promise<void> => {
    await ipc("gmail:snoozeThread", { accountId, threadId, dueAt });
    track("snooze");
  },
  sendMessage: async (params: SendMessageParams): Promise<SendResult> => {
    const result = await (params.scheduledAt === undefined
      ? ipc("gmail:sendMessage", params)
      : ipc("gmail:scheduleMessage", { ...params, scheduledAt: params.scheduledAt }));
    if (result.status === "sent") track("message_sent");
    if (result.status === "scheduled") track("send_scheduled");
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
    ipc("gmail:getAttachment", params),

  getAttachmentData: (params: GetAttachmentDataParams): Promise<{ base64: string; size: number }> =>
    ipc("gmail:getAttachmentData", params),

  openComposeAttachment: (params: { name: string; base64: string }): Promise<{ ok: boolean }> =>
    ipc("gmail:openComposeAttachment", params),

  proxyImage: (url: string): Promise<{ dataUrl: string | null }> =>
    ipc("gmail:proxyImage", { url }),

  openAttachment: (params: AttachmentFileParams): Promise<{ ok: boolean }> =>
    ipc("gmail:openAttachment", params),

  dragAttachment: (params: AttachmentFileParams): Promise<{ ok: boolean }> =>
    ipc("gmail:dragAttachment", params),

  pickAttachments: (existingBytes: number): Promise<PickAttachmentsResult> =>
    ipc("gmail:pickAttachments", { existingBytes }),

  suggestContacts: (params: { q: string; limit?: number }): Promise<ContactSuggestion[]> =>
    ipc("gmail:suggestContacts", params),

  syncAccount: (accountId: string): Promise<SyncStatus> => ipc("gmail:syncAccount", { accountId }),

  getSyncStatus: async (accountId: string): Promise<SyncStatus> => {
    const status = await ipc("gmail:getSyncStatus", { accountId });
    // Seen finishing here: a mailbox synced before the user agreed isn't a first sync.
    if (!status.fullSyncDone) syncing.add(accountId);
    else if (syncing.delete(accountId)) track("first_sync_done");
    return status;
  },

  getSenderAvatar: (accountId: string, email: string): Promise<{ dataUrl: string | null }> =>
    ipc("gmail:getSenderAvatar", { accountId, email }),

  getSyncSettings: (): Promise<SyncSettings> => ipc("settings:get"),

  setSyncSettings: (params: SettingsPatch): Promise<SyncSettings> => {
    for (const [key, value] of Object.entries(params)) trackSetting(key, value);
    return ipc("settings:set", params);
  },
};
