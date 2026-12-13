import { useLabels } from "@otter/client/mail/hooks";
import { useCapabilities } from "@otter/client/mail/capabilities";
import { actedFrom, archiveFrom } from "@otter/client/mail/archive";
import type { MailLabel, MessageDetail, MessageSummary } from "@otter/client/mail/types";
import { type conversationRows, leavesList } from "./conversation";
import { useTriage } from "./use-triage";
import { clearUndo } from "@otter/client/mail/undo";

type ReaderActionInput = {
  accountId: string;
  message: MessageDetail;
  threadId: string | null;
  threadMessages: MessageSummary[];
  listLabelId: string | null;
  view: ReturnType<typeof conversationRows>;
  onAdvance?: () => void;
  onDeselect?: () => void;
};

export function useReaderActions({
  accountId,
  message,
  threadId,
  threadMessages,
  listLabelId,
  view,
  onAdvance,
  onDeselect,
}: ReaderActionInput) {
  const { isThread, isUnread, isFlagged, labelIds, rows } = view;
  const messageId = message.id;
  const conversationId = threadId || messageId;
  const labels = useLabels(accountId).data;
  const capabilities = useCapabilities(accountId);
  const triage = useTriage();
  const labelsById = new Map((labels ?? []).map((label) => [label.id, label]));
  const messageLabels = labelIds
    .map((id) => labelsById.get(id))
    .filter((label): label is MailLabel => label?.type === "user");
  const archiveSource = archiveFrom(
    isThread ? labelIds : message.labelIds,
    listLabelId ? labelsById.get(listLabelId) : undefined,
    capabilities,
  );
  const from = actedFrom(listLabelId ? [listLabelId] : []);
  const target = {
    accountId,
    messageId,
    threadId: isThread ? (threadId ?? undefined) : undefined,
    from,
  };
  const isJunk = message.labelIds.includes("SPAM");

  return {
    labels,
    messageLabels,
    capabilities,
    view,
    archiveSource,
    isJunk,
    from,
    conversationId,
    extensionTarget: { accountId, messageId, subject: message.subject },
    snoozed: onAdvance ?? onDeselect,
    toggleRead() {
      if (isUnread) return triage.change(target, "read");
      const last = target.threadId ? threadMessages.at(-1)?.id : undefined;
      triage.change({ accountId, messageId: last ?? messageId }, "unread");
      // Staying in the reader would immediately mark it read again.
      onDeselect?.();
    },
    toggleFlag: () => triage.change(target, isFlagged ? "unflag" : "flag"),
    toggleJunk() {
      if (!isJunk) onAdvance?.();
      triage.change(target, isJunk ? "notJunk" : "junk");
    },
    archive() {
      if (!archiveSource) return triage.change(target, "inbox");
      onAdvance?.();
      triage.change(target, { archiveFrom: archiveSource });
    },
    removeInbox: () => triage.change(target, { archiveFrom: "INBOX" }),
    removeLabel: (labelId: string) =>
      triage.modifyThread({
        accountId,
        threadId: conversationId,
        removeLabelIds: [labelId],
      }),
    trash() {
      onAdvance?.();
      triage.trash(target);
    },
    restore: () => triage.restore(target),
    deleteForever() {
      onAdvance?.();
      triage.deleteForever({ accountId, threadIds: [conversationId] });
      clearUndo();
    },
    trashRow(row: MessageSummary) {
      if (leavesList(row, threadMessages, listLabelId, rows.length === 1)) onAdvance?.();
      triage.trash({ accountId, messageId: row.id });
    },
  };
}

export type ReaderActions = ReturnType<typeof useReaderActions>;
