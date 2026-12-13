export { useDebouncedValue } from "@otter/client/use-debounced-value";
export { MAY_HAVE_BEEN_SENT, useWriteFailureToasts, useExternalMailChanges } from "./notices.ts";
export { queryKeys, type SearchScope } from "./query-keys.ts";
export {
  useAccounts,
  accountsQuery,
  useUpdateAccount,
  useAddAccount,
  useMailProviders,
  useAddImapAccount,
  useSignInImap,
  useRemoveAccount,
} from "./accounts.ts";
export {
  useLabels,
  useCreateLabel,
  useUpdateLabel,
  useDeleteLabel,
  useAllAccountLabels,
  useLabelResolver,
} from "./labels.ts";
export {
  useRunMailAction,
  usePruneThreadRows,
  useDiscardThreadDrafts,
  useMarkLabelRead,
  useEmptyFolder,
  useModifyMessage,
  useTrashMessage,
  useModifyThread,
  useTrashThread,
  useDeleteThreadsForever,
  useUntrashThread,
  useUntrashMessage,
} from "./changes.ts";
export {
  messagesQuery,
  useMessages,
  useSearchMessages,
  useMailSearch,
  useCombinedMessages,
  useCombinedCounts,
} from "./inbox.ts";
export {
  threadQuery,
  useThread,
  useThreads,
  webLinkQuery,
  messageQuery,
  prefetchMessage,
  useMessage,
} from "./reading.ts";
export { useSendMessage, useSuggestContacts, useGetAttachment } from "./compose.ts";
export {
  syncStatusPollMs,
  useSyncStatus,
  useAccountSync,
  syncLabel,
  useGlobalSyncStatus,
  useSyncAccountLabels,
} from "./sync.ts";
