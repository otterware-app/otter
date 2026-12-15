import { isDraftRow } from "../client/list-keys.ts";
import { ExtensionContextMenuActions } from "@otter/otter-web/extension-kit/extensions/slots";
import { inNewWindow } from "@otter/otter-web/extension-kit/new-window-click";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import type React from "react";
import {
  AppWindowIcon,
  ArchiveIcon,
  ArchiveXIcon,
  FolderIcon,
  ShieldCheckIcon,
  SquareDashedIcon,
  TagIcon,
  ClockIcon,
  FlagIcon,
  MailIcon,
  MailOpenIcon,
  RotateCcwIcon,
  InboxIcon,
  Trash2Icon,
} from "lucide-react";
import { actedFrom } from "../client/archive.ts";
import { renderLabelChoices, useLabelChoices } from "./label-picker-menu";
import type { MessageSummary } from "../client/types.ts";
import { isJunk, rowLabels } from "../client/rows.ts";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import {
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from "@otter/ui/components/context-menu";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { rowTarget } from "./triage";
import type { Triage } from "./use-triage";

const CONTEXT_MENU_KIT = {
  Item: ContextMenuItem,
  CheckboxItem: ContextMenuCheckboxItem,
  Sub: ContextMenuSub,
  Separator: ContextMenuSeparator,
};

type RowActions = ReturnType<typeof rowActions>;

export function rowActions(
  message: MessageSummary,
  accountId: string,
  viewLabelIds: ReadonlySet<string>,
  archiveFrom: (labels: string[]) => string | null,
  triage: Triage,
  onAdvance: () => void,
  onMarkUnread: () => void,
) {
  const from = actedFrom(viewLabelIds);
  const target = rowTarget(message, accountId, from);
  const labelIds = rowLabels(message);
  const unread = message.threadUnread ?? message.unread;
  const flagged = message.threadStarred ?? message.starred;
  const trashed = labelIds.includes("TRASH");
  const discards = isDraftRow(message);
  const junk = isJunk(labelIds, viewLabelIds.has("SPAM"));
  const archiveSource = archiveFrom(labelIds);

  return {
    message,
    ownerAccountId: target.accountId,
    threadId: message.threadId || message.id,
    draft: discards,
    labelIds,
    from,
    unread,
    flagged,
    junk,
    archiveSource,
    trashed,
    inInbox: labelIds.includes("INBOX"),
    trashLabel: trashed ? "Restore from trash" : discards ? "Discard draft" : "Move to trash",
    toggleRead() {
      triage.change(target, unread ? "read" : "unread");
      if (!unread) onMarkUnread();
    },
    toggleJunk: () => triage.change(target, junk ? "notJunk" : "junk"),
    toggleStar(event?: React.MouseEvent) {
      event?.stopPropagation();
      triage.change(target, flagged ? "unflag" : "flag");
    },
    archive(event?: React.MouseEvent) {
      event?.stopPropagation();
      if (archiveSource) onAdvance();
      triage.change(target, archiveSource ? { archiveFrom: archiveSource } : "inbox");
    },
    trash(event?: React.MouseEvent) {
      event?.stopPropagation();
      if (trashed) return triage.restore(target);
      onAdvance();
      triage.trash(target, discards);
    },
  };
}
export function RowHoverActions({
  onSnooze,
  actions: a,
}: {
  actions: RowActions;
  onSnooze: () => void;
}) {
  return (
    <div className="message-list-hover-actions surface-glass invisible absolute right-(--message-row-end) bottom-(--message-row-inset) z-[2] flex items-center gap-0.5 rounded-pill p-0.5 group-hover/row:visible [&_button]:rounded-pill [&_button:hover]:bg-row-highlight">
      {a.draft || a.trashed || a.junk ? null : (
        <HintTooltip
          label={a.archiveSource ? "Archive" : "Move to inbox"}
          hint={<ShortcutText command="message.archive" />}
        >
          <IconButton label={a.archiveSource ? "Archive" : "Move to inbox"} onClick={a.archive}>
            {a.archiveSource ? (
              <ArchiveIcon className="size-3.5" />
            ) : (
              <InboxIcon className="size-3.5" />
            )}
          </IconButton>
        </HintTooltip>
      )}
      <HintTooltip label={a.unread ? "Mark as read" : "Mark as unread"}>
        <IconButton
          label={a.unread ? "Mark as read" : "Mark as unread"}
          onClick={(e) => {
            e.stopPropagation();
            a.toggleRead();
          }}
        >
          {a.unread ? <MailOpenIcon className="size-3.5" /> : <MailIcon className="size-3.5" />}
        </IconButton>
      </HintTooltip>
      <HintTooltip label={a.flagged ? "Unflag" : "Flag"}>
        <IconButton label={a.flagged ? "Unflag" : "Flag"} onClick={a.toggleStar}>
          <FlagIcon className={cn("size-3.5", a.flagged && "fill-current text-(--red)")} />
        </IconButton>
      </HintTooltip>
      {!a.draft && a.inInbox && !a.trashed && !a.junk ? (
        <HintTooltip label="Snooze">
          <IconButton
            label="Snooze"
            onClick={(e) => {
              e.stopPropagation();
              onSnooze();
            }}
          >
            <ClockIcon className="size-3.5" />
          </IconButton>
        </HintTooltip>
      ) : null}
      <HintTooltip label={a.trashLabel}>
        <IconButton label={a.trashLabel} onClick={a.trash}>
          {a.trashed ? <RotateCcwIcon className="size-3.5" /> : <Trash2Icon className="size-3.5" />}
        </IconButton>
      </HintTooltip>
    </div>
  );
}

export function RowMenu({
  onOpen,
  onSelectAll,
  onChatAgent,
  onSnooze,
  onDeleteForever,
  actions: a,
}: {
  actions: RowActions;
  onOpen: () => void;
  onSelectAll: () => void;
  onChatAgent: () => void;
  onSnooze: () => void;
  onDeleteForever: () => void;
}) {
  const { message } = a;
  const choice = {
    accountId: a.ownerAccountId,
    threadId: a.threadId,
    messageId: a.draft ? message.id : undefined,
    labelIds: a.labelIds,
  };
  const labelChoices = useLabelChoices(choice);
  const folderChoices = useLabelChoices({ ...choice, folders: true, from: a.from });
  return (
    <>
      <ContextMenuItem icon={<AppWindowIcon />} onClick={() => inNewWindow(onOpen)}>
        Open in New Window
      </ContextMenuItem>
      <ContextMenuItem icon={<SquareDashedIcon />} onClick={onSelectAll}>
        Select all
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem icon={a.unread ? <MailOpenIcon /> : <MailIcon />} onClick={a.toggleRead}>
        {a.unread ? "Mark as read" : "Mark as unread"}
      </ContextMenuItem>
      <ContextMenuItem icon={<FlagIcon />} onClick={() => a.toggleStar()}>
        {a.flagged ? "Unflag" : "Flag"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem icon={<AgentIcon />} onClick={onChatAgent}>
        Open in agent chat
      </ContextMenuItem>
      <ExtensionContextMenuActions
        target={{ accountId: a.ownerAccountId, messageId: message.id, subject: message.subject }}
      />
      <ContextMenuSeparator />
      <ContextMenuSub
        icon={labelChoices.folders ? <FolderIcon /> : <TagIcon />}
        label={labelChoices.title}
      >
        {renderLabelChoices(labelChoices, CONTEXT_MENU_KIT)}
      </ContextMenuSub>
      {labelChoices.alsoFolders ? (
        <ContextMenuSub icon={<FolderIcon />} label={folderChoices.title}>
          {renderLabelChoices(folderChoices, CONTEXT_MENU_KIT)}
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      {a.draft || a.trashed || a.junk ? null : (
        <ContextMenuItem
          icon={a.archiveSource ? <ArchiveIcon /> : <InboxIcon />}
          onClick={() => a.archive()}
        >
          {a.archiveSource ? "Archive" : "Move to inbox"}
        </ContextMenuItem>
      )}
      {!a.draft && a.inInbox && !a.trashed && !a.junk && (
        <ContextMenuItem icon={<ClockIcon />} onClick={onSnooze}>
          Snooze…
        </ContextMenuItem>
      )}
      {a.draft || a.trashed ? null : (
        <ContextMenuItem
          icon={a.junk ? <ShieldCheckIcon /> : <ArchiveXIcon />}
          onClick={a.toggleJunk}
        >
          {a.junk ? "Not junk" : "Move to junk"}
        </ContextMenuItem>
      )}
      {a.trashed ? (
        <ContextMenuItem icon={<RotateCcwIcon />} onClick={() => a.trash()}>
          Restore from trash
        </ContextMenuItem>
      ) : (
        <ContextMenuItem icon={<Trash2Icon />} variant="destructive" onClick={() => a.trash()}>
          {a.trashLabel}
        </ContextMenuItem>
      )}
      {a.trashed || a.junk ? (
        <ContextMenuItem icon={<Trash2Icon />} variant="destructive" onClick={onDeleteForever}>
          Delete forever…
        </ContextMenuItem>
      ) : null}
    </>
  );
}
