import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { removeCalendarLinks } from "@otter/runtime/connections/state";
import { getDb, atomic } from "./database.ts";
import { forgetPendingLabels } from "./pending-label-writes.ts";
import { forgetDeletions } from "./deletions.ts";

export { getKv, setKv } from "@otter/runtime/connections/state";

const deleteAccountRows = Effect.fnUntraced(function* (
  accountId: string,
  options?: { keepDeliveries?: boolean },
) {
  const sql = yield* getDb;

  yield* sql`DELETE FROM messages WHERE accountId = ${accountId}`;
  yield* sql`DELETE FROM message_labels WHERE accountId = ${accountId}`;
  yield* sql`DELETE FROM labels WHERE accountId = ${accountId}`;
  yield* sql`DELETE FROM sync_state WHERE accountId = ${accountId}`;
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
    "outlookMailbox",
    "outlookDelta",
    "outlookPeeked",
    "outlookSubscription",
    "imapSync",
    "imapTrashedFrom",
    "imapDeliveredTo",
  ].map((prefix) => `${prefix}:${accountId}`);
  yield* sql`DELETE FROM kv WHERE ${sql.in("key", kvKeys)}`;
  yield* removeCalendarLinks(accountId);
  yield* sql`DELETE FROM kv WHERE instr(key, ${"outlookDraftAttachments:" + accountId + ":"}) = 1 OR instr(key, ${"unsubscribed:" + accountId + ":"}) = 1`;
}, atomic);
export const removeAccountData = Effect.fnUntraced(function* (
  accountId: string,
  options?: { keepDeliveries?: boolean },
) {
  yield* deleteAccountRows(accountId, options);
  forgetPendingLabels(accountId);
  forgetDeletions(accountId);
}, undisturbed);
export { wasMessageDeleted } from "./deletions.ts";
export {
  upsertMessages,
  upsertMessageDetail,
  upsertMessageDetails,
  deleteOlderDraftVersions,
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
  getMessageSender,
  getStoredDraftRevision,
  getStoredReplyHeaders,
  getDraftId,
  getDraftForSession,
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
export type { ScopedRule } from "./scope.ts";
export { getCombinedThreadsByRules, countCombinedByRules } from "./combined.ts";
export { type SearchScope, searchMessages } from "./search.ts";
