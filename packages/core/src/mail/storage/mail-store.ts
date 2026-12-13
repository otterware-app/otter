import { getDb } from "./database.ts";
import { forgetPendingLabels } from "./pending-label-writes.ts";
import { forgetDeletions } from "./deletions.ts";

export function removeAccountData(accountId: string, options?: { keepDeliveries?: boolean }): void {
  const d = getDb();
  d.exec("BEGIN");
  try {
    d.prepare("DELETE FROM messages WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM message_labels WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM labels WHERE accountId = ?").run(accountId);
    d.prepare("DELETE FROM sync_state WHERE accountId = ?").run(accountId);
    // A re-added account must start its first sync from scratch.
    const kvKeys = [
      "attachmentCache",
      ...(options?.keepDeliveries ? [] : ["deliveryReceipts"]),
      "fullSyncCursor",
      "fullSyncSeed",
      "fullSyncRefresh",
      "replayFrom",
      "spamTrashBackfilled",
      "gmailWatch",
      "googleCalendarChannels",
      "outlookMailbox",
      "outlookDelta",
      "outlookPeeked",
      "outlookSubscription",
      "outlookCalendarSubscription",
      "imapSync",
      "imapTrashedFrom",
      "imapDeliveredTo",
    ].map((prefix) => `${prefix}:${accountId}`);
    d.prepare(`DELETE FROM kv WHERE key IN (${kvKeys.map(() => "?").join(", ")})`).run(...kvKeys);
    // An invite records its source in the key and its destination in the value.
    d.prepare(`DELETE FROM kv
      WHERE instr(key, ?) = 1
         OR instr(key, ?) = 1
         OR instr(key, ?) = 1
         OR (instr(key, 'invite-added:') = 1 AND
             CASE WHEN json_valid(value) THEN json_extract(value, '$.accountId') END = ?)`).run(
      `outlookDraftAttachments:${accountId}:`,
      `invite-added:${accountId}:`,
      `unsubscribed:${accountId}:`,
      accountId,
    );
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
  forgetPendingLabels(accountId);
  forgetDeletions(accountId);
}
export { wasMessageDeleted } from "./deletions.ts";
export {
  upsertMessages,
  upsertMessageDetail,
  upsertMessageDetails,
  deleteOtherDraftsInThread,
  deleteMessage,
  renameMessage,
  getMessageIdsByHeader,
  getMessageIdsWithPrefix,
  getMessageLabelIds,
  applyLabelChange,
  applyLabelChanges,
  deleteThread,
  invalidateMessageDetail,
  setReplyHeaders,
  setDraftId,
} from "./messages.ts";
export {
  addressList,
  suggestContacts,
  type AddressCounts,
  getAddressEvidence,
} from "./contacts.ts";
export { recountLabels } from "./counts.ts";
export { type AliasScope, type RestScope, type MailboxScope } from "./scope.ts";
export { getThreadsPage, countLabel, getAliasLabels, withoutAliasMail } from "./mailboxes.ts";
export {
  getThreadForReading,
  getCopies,
  setDeliveredTo,
  getThreadSummaries,
  getThreadMessages,
  getMessageDetail,
  getStoredDraftRevision,
  getStoredReplyHeaders,
  getDraftId,
} from "./reading.ts";
export { getUndownloadedMessages, countUndownloaded, markBodyFetchFailed } from "./downloads.ts";
export { type HistoryOp, applyHistoryChanges } from "./history.ts";
export {
  filterUnknownIds,
  getAllMessageLabels,
  getMessageDates,
  countAllMessages,
  type SyncStateRow,
  getSyncState,
  getKv,
  setKv,
  setSyncState,
  setSyncCheckpoint,
} from "./sync-state.ts";
export {
  getUnreadIdsForLabel,
  getMessageIdsForLabel,
  countInboxUnreadAll,
  countMessagesForLabel,
  countUnreadForLabel,
  getLabelUnread,
  upsertLabels,
  getLabels,
  putLabel,
  editLabelLocally,
  removeLabelLocally,
} from "./labels.ts";
export { type ScopedRule, getCombinedThreadsByRules, countCombinedByRules } from "./combined.ts";
export { type SearchScope, searchMessages } from "./search.ts";
