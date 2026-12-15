import { isDraftRow } from "../client/list-keys.ts";
import { useState } from "react";
import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import {
  ArchiveIcon,
  ArchiveXIcon,
  MailIcon,
  MailOpenIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
  ListChecksIcon,
} from "lucide-react";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import type { MessageSummary } from "../client/types.ts";
import { isJunk, rowLabels } from "../client/rows.ts";
import { beginUndoGroup, clearUndo } from "../client/undo.ts";
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
} from "@otter/ui/components/context-menu";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { selectedThreads } from "./list-selection";
import { rowTarget, type MailTarget } from "./triage";
import type { Triage } from "./use-triage";
import type { ListLabels } from "./use-list-messages";
import { listKey, type ListNavigation } from "./use-list-navigation";

type Props = {
  accountId: string;
  labelId: string;
  labels: ListLabels;
  navigation: ListNavigation;
  triage: Triage;
  onDeselect: () => void;
  onOpenChat?: () => void;
};

export function useListActions({
  accountId,
  labelId,
  labels,
  navigation,
  triage,
  onDeselect,
  onOpenChat,
}: Props) {
  const { checkedRows, selectedRow, focusedMessage, checkedCount, clearChecked, advanceFrom } =
    navigation;
  const { fromFor, archiveSourceOf } = labels;
  const targetOf = (row: MessageSummary) =>
    rowTarget(row, accountId, fromFor(row.accountId ?? accountId));
  const bulkDiscards = checkedRows.some(isDraftRow);
  const allTrashed = checkedCount > 0 && checkedRows.every((m) => rowLabels(m).includes("TRASH"));
  const allJunk =
    !allTrashed &&
    checkedCount > 0 &&
    checkedRows.every((m) => isJunk(rowLabels(m), labelId === "SPAM"));

  const bulk = (run: (row: MessageSummary) => void, undoable = true) => {
    if (undoable) beginUndoGroup(checkedCount);
    for (const row of checkedRows) run(row);
    clearChecked();
  };
  const bulkArchive = () =>
    !bulkDiscards &&
    bulk((row) => {
      const source = archiveSourceOf(rowLabels(row)) ?? "INBOX";
      triage.change(targetOf(row), { archiveFrom: source });
    });
  const bulkTrash = () =>
    bulk((row) => triage.trash(targetOf(row), isDraftRow(row)), !bulkDiscards);
  const bulkUntrash = () => bulk((row) => triage.restore(targetOf(row)), false);
  const bulkJunk = () => !bulkDiscards && bulk((row) => triage.change(targetOf(row), "junk"));
  const bulkNotJunk = () => bulk((row) => triage.change(targetOf(row), "notJunk"));
  const bulkMarkRead = () => bulk((row) => triage.change(targetOf(row), "read"), false);
  const bulkMarkUnread = () => {
    if (selectedRow && navigation.checked(selectedRow)) onDeselect();
    bulk((row) => triage.change(targetOf(row), "unread"));
  };

  // Capture the owners before opening the dialog. A later route can have the same message ids.
  const [pendingDelete, setPendingDelete] = useState<{
    scope: string;
    count: number;
    byAccount: ReturnType<typeof selectedThreads>;
  } | null>(null);
  if (pendingDelete && pendingDelete.scope !== navigation.scope) setPendingDelete(null);
  const askDelete = (rows: MessageSummary[]) =>
    setPendingDelete({
      scope: navigation.scope,
      count: rows.length,
      byAccount: selectedThreads(rows, accountId),
    });
  const handleDeleteForeverConfirm = () => {
    if (!pendingDelete || pendingDelete.scope !== navigation.scope) return;
    setPendingDelete(null);
    for (const [owner, threadIds] of pendingDelete.byAccount) {
      triage.deleteForever({ accountId: owner, threadIds });
    }
    // Nothing to undo into: an older undo would now target deleted mail.
    clearUndo();
    clearChecked();
  };

  // Triage keys apply to the selection, the focused reply, or the whole conversation.
  const selected = (
    run: (target: MailTarget, ids: string[], row: MessageSummary) => void,
    several?: () => void,
  ) =>
    listKey(() => {
      if (several && checkedCount) return several();
      if (!selectedRow) return false;
      const target = targetOf(selectedRow);
      if (focusedMessage) {
        run(
          { accountId: target.accountId, messageId: focusedMessage.id },
          focusedMessage.labelIds,
          selectedRow,
        );
      } else run(target, rowLabels(selectedRow), selectedRow);
    });
  useCommandHandlers({
    "message.archive": selected((target, ids, row) => {
      if (isDraftRow(row)) return;
      const source = archiveSourceOf(ids);
      if (source) advanceFrom(row, focusedMessage);
      triage.change(target, source ? { archiveFrom: source } : "inbox");
    }, bulkArchive),
    "message.trash": selected(
      (target, ids, row) => {
        if (ids.includes("TRASH")) return triage.restore(target);
        advanceFrom(row, focusedMessage);
        triage.trash(target, isDraftRow(row));
      },
      allTrashed ? bulkUntrash : bulkTrash,
    ),
    "message.junk": selected(
      (target, ids, row) => {
        if (isDraftRow(row)) return;
        advanceFrom(row, focusedMessage);
        triage.change(target, isJunk(ids, labelId === "SPAM") ? "notJunk" : "junk");
      },
      allJunk ? bulkNotJunk : bulkJunk,
    ),
    "message.star": selected((target, _ids, row) => {
      const starred = focusedMessage?.starred ?? row.threadStarred ?? row.starred;
      triage.change(target, starred ? "unflag" : "flag");
    }),
    "message.markUnread": selected((target) => {
      triage.change(target, "unread");
      onDeselect();
    }, bulkMarkUnread),
    "message.markRead": selected((target) => triage.change(target, "read"), bulkMarkRead),
  });

  return {
    selection: {
      count: checkedCount,
      allTrashed,
      allJunk,
      bulkDiscards,
      deleteLabel: bulkDiscards
        ? checkedRows.every(isDraftRow)
          ? checkedCount === 1
            ? "Discard draft"
            : "Discard drafts"
          : "Move to trash and discard drafts"
        : "Move to trash",
      bulkArchive,
      bulkTrash,
      bulkUntrash,
      bulkJunk,
      bulkNotJunk,
      bulkMarkRead,
      bulkMarkUnread,
      selectAll: checkedCount < navigation.visible.length ? navigation.selectAll : undefined,
      clearChecked,
      onOpenChat,
      deleteForever: () => askDelete(checkedRows),
    },
    deleteForever: (row: MessageSummary) => askDelete([row]),
    confirmDelete: {
      count: pendingDelete?.count ?? 0,
      close: () => setPendingDelete(null),
      confirm: handleDeleteForeverConfirm,
    },
  };
}

type SelectionActions = ReturnType<typeof useListActions>["selection"];
export function SelectionMenu({
  count,
  allTrashed,
  allJunk,
  bulkDiscards,
  deleteLabel,
  bulkArchive,
  bulkTrash,
  bulkUntrash,
  bulkNotJunk,
  bulkJunk,
  bulkMarkRead,
  bulkMarkUnread,
  selectAll,
  onOpenChat,
  deleteForever,
}: SelectionActions) {
  return (
    <>
      <ContextMenuLabel>{count} selected</ContextMenuLabel>
      {selectAll ? <ContextMenuItem onClick={selectAll}>Select all</ContextMenuItem> : null}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={bulkMarkRead}>Mark as read</ContextMenuItem>
      <ContextMenuItem onClick={bulkMarkUnread}>Mark as unread</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onOpenChat?.()}>Open in agent chat</ContextMenuItem>
      <ContextMenuSeparator />
      {allTrashed ? (
        <ContextMenuItem onClick={bulkUntrash}>Restore from trash</ContextMenuItem>
      ) : allJunk ? (
        <>
          <ContextMenuItem onClick={bulkNotJunk}>Not junk</ContextMenuItem>
          <ContextMenuItem variant="destructive" onClick={bulkTrash}>
            Move to trash
          </ContextMenuItem>
        </>
      ) : (
        <>
          {!bulkDiscards && (
            <>
              <ContextMenuItem onClick={bulkArchive}>Archive</ContextMenuItem>
              <ContextMenuItem onClick={bulkJunk}>Move to junk</ContextMenuItem>
            </>
          )}
          <ContextMenuItem variant="destructive" onClick={bulkTrash}>
            {deleteLabel}
          </ContextMenuItem>
        </>
      )}
      {allTrashed || allJunk ? (
        <ContextMenuItem variant="destructive" onClick={deleteForever}>
          Delete forever…
        </ContextMenuItem>
      ) : null}
    </>
  );
}

export function SelectionToolbar({
  count,
  allTrashed,
  allJunk,
  bulkDiscards,
  deleteLabel,
  bulkArchive,
  bulkTrash,
  bulkUntrash,
  bulkNotJunk,
  bulkJunk,
  bulkMarkRead,
  bulkMarkUnread,
  selectAll,
  onOpenChat,
  clearChecked,
  deleteForever,
}: SelectionActions) {
  if (!count) return null;
  return (
    <div className="absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
      <div className="surface-glass flex items-center gap-0.5 rounded-pill px-2 py-1 [&_button]:rounded-pill">
        <span className="pl-1 text-sm font-medium tabular-nums text-foreground">{count}</span>
        <span className="pr-1 text-sm text-muted-foreground">selected</span>
        {selectAll ? (
          <HintTooltip label="Select all">
            <IconButton label="Select all" onClick={selectAll}>
              <ListChecksIcon className="size-3.5" />
            </IconButton>
          </HintTooltip>
        ) : null}
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        {allTrashed ? (
          <>
            <HintTooltip label="Restore from Trash">
              <IconButton label="Restore from Trash" onClick={bulkUntrash}>
                <RotateCcwIcon className="size-3.5" />
              </IconButton>
            </HintTooltip>
            <HintTooltip label="Delete Forever">
              <IconButton label="Delete Forever" onClick={deleteForever}>
                <Trash2Icon className="size-4 text-(--red)" />
              </IconButton>
            </HintTooltip>
          </>
        ) : allJunk ? (
          <>
            <HintTooltip label="Not Junk: move to Inbox">
              <IconButton label="Not Junk" onClick={bulkNotJunk}>
                <ShieldCheckIcon className="size-3.5" />
              </IconButton>
            </HintTooltip>
            <HintTooltip label="Move to Trash">
              <IconButton label="Move to Trash" onClick={bulkTrash}>
                <Trash2Icon className="size-3.5" />
              </IconButton>
            </HintTooltip>
            <HintTooltip label="Delete Forever">
              <IconButton label="Delete Forever" onClick={deleteForever}>
                <Trash2Icon className="size-4 text-(--red)" />
              </IconButton>
            </HintTooltip>
          </>
        ) : (
          <>
            {!bulkDiscards && (
              <HintTooltip label="Archive">
                <IconButton label="Archive" onClick={bulkArchive}>
                  <ArchiveIcon className="size-3.5" />
                </IconButton>
              </HintTooltip>
            )}
            <HintTooltip label={deleteLabel}>
              <IconButton label={deleteLabel} onClick={bulkTrash}>
                <Trash2Icon className="size-3.5" />
              </IconButton>
            </HintTooltip>
            {!bulkDiscards && (
              <HintTooltip label="Move to Junk">
                <IconButton label="Move to Junk" onClick={bulkJunk}>
                  <ArchiveXIcon className="size-3.5" />
                </IconButton>
              </HintTooltip>
            )}
          </>
        )}
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <HintTooltip label="Mark as read">
          <IconButton label="Mark as read" onClick={bulkMarkRead}>
            <MailOpenIcon className="size-3.5" />
          </IconButton>
        </HintTooltip>
        <HintTooltip label="Mark as unread">
          <IconButton label="Mark as unread" onClick={bulkMarkUnread}>
            <MailIcon className="size-3.5" />
          </IconButton>
        </HintTooltip>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <HintTooltip label="Chat about the selection with the agent">
          <IconButton label="Open in agent chat" onClick={() => onOpenChat?.()}>
            <AgentIcon className="size-3.5" />
          </IconButton>
        </HintTooltip>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <HintTooltip label="Clear selection" hint="Esc">
          <IconButton label="Clear selection" onClick={clearChecked}>
            <XIcon className="size-3.5" />
          </IconButton>
        </HintTooltip>
      </div>
    </div>
  );
}

export function DeleteConversations({
  count,
  close,
  confirm,
}: ReturnType<typeof useListActions>["confirmDelete"]) {
  return (
    <Dialog
      open={count > 0}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title="Delete Forever"
      confirmLabel="Delete Forever"
      confirmVariant="primary"
      onConfirm={confirm}
    >
      <Text variant="small">
        Permanently delete {count === 1 ? "this conversation" : `${count} conversations`}? This
        cannot be undone.
      </Text>
    </Dialog>
  );
}
