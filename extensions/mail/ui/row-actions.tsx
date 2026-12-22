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

const MARK_READ = { label: "Mark as read", Icon: MailOpenIcon };
const MARK_UNREAD = { label: "Mark as unread", Icon: MailIcon };
const ARCHIVE = { label: "Archive", Icon: ArchiveIcon };
const MOVE_TO_INBOX = { label: "Move to inbox", Icon: InboxIcon };
const JUNK = { label: "Move to junk", Icon: ArchiveXIcon };
const NOT_JUNK = { label: "Not junk", Icon: ShieldCheckIcon };
const RESTORE = { label: "Restore from trash", Icon: RotateCcwIcon, variant: "default" } as const;
const TRASH = { label: "Move to trash", Icon: Trash2Icon, variant: "destructive" } as const;
const DISCARD = { ...TRASH, label: "Discard draft" };

type RowActions = ReturnType<typeof rowActions>;

function rowState(message: MessageSummary, inJunkView: boolean) {
  const labelIds = rowLabels(message);
  const draft = isDraftRow(message);
  const trashed = labelIds.includes("TRASH");
  const junk = isJunk(labelIds, inJunkView);
  const canArchive = !draft && !trashed && !junk;
  return {
    labelIds,
    draft,
    trashed,
    junk,
    unread: message.threadUnread ?? message.unread,
    flagged: message.threadStarred ?? message.starred,
    canArchive,
    canSnooze: canArchive && labelIds.includes("INBOX"),
    canJunk: !draft && !trashed,
    canDeleteForever: trashed || junk,
  };
}

function trashAction({ trashed, draft }: { trashed: boolean; draft: boolean }) {
  if (trashed) return RESTORE;
  return draft ? DISCARD : TRASH;
}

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
  const state = rowState(message, viewLabelIds.has("SPAM"));
  const { unread, flagged, junk, trashed, draft } = state;
  const archiveSource = archiveFrom(state.labelIds);

  return {
    ...state,
    message,
    ownerAccountId: target.accountId,
    threadId: message.threadId || message.id,
    from,
    readAction: unread ? MARK_READ : MARK_UNREAD,
    flagLabel: flagged ? "Unflag" : "Flag",
    archiveAction: archiveSource ? ARCHIVE : MOVE_TO_INBOX,
    junkAction: junk ? NOT_JUNK : JUNK,
    trashAction: trashAction(state),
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
      triage.trash(target, draft);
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
  const { readAction, archiveAction, trashAction } = a;
  return (
    <div className="message-list-hover-actions surface-glass invisible absolute right-(--message-row-end) bottom-(--message-row-inset) z-[2] flex items-center gap-0.5 rounded-pill p-0.5 group-hover/row:visible [&_button]:rounded-pill [&_button:hover]:bg-row-highlight">
      {a.canArchive ? (
        <HintTooltip label={archiveAction.label} hint={<ShortcutText command="message.archive" />}>
          <IconButton label={archiveAction.label} onClick={a.archive}>
            <archiveAction.Icon className="size-3.5" />
          </IconButton>
        </HintTooltip>
      ) : null}
      <HintTooltip label={readAction.label}>
        <IconButton
          label={readAction.label}
          onClick={(e) => {
            e.stopPropagation();
            a.toggleRead();
          }}
        >
          <readAction.Icon className="size-3.5" />
        </IconButton>
      </HintTooltip>
      <HintTooltip label={a.flagLabel}>
        <IconButton label={a.flagLabel} onClick={a.toggleStar}>
          <FlagIcon className={cn("size-3.5", a.flagged && "fill-current text-(--red)")} />
        </IconButton>
      </HintTooltip>
      {a.canSnooze ? (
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
      <HintTooltip label={trashAction.label}>
        <IconButton label={trashAction.label} onClick={a.trash}>
          <trashAction.Icon className="size-3.5" />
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
  const { message, readAction, archiveAction, junkAction, trashAction } = a;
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
      <ContextMenuItem icon={<readAction.Icon />} onClick={a.toggleRead}>
        {readAction.label}
      </ContextMenuItem>
      <ContextMenuItem icon={<FlagIcon />} onClick={() => a.toggleStar()}>
        {a.flagLabel}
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
      {a.canArchive ? (
        <ContextMenuItem icon={<archiveAction.Icon />} onClick={() => a.archive()}>
          {archiveAction.label}
        </ContextMenuItem>
      ) : null}
      {a.canSnooze ? (
        <ContextMenuItem icon={<ClockIcon />} onClick={onSnooze}>
          Snooze…
        </ContextMenuItem>
      ) : null}
      {a.canJunk ? (
        <ContextMenuItem icon={<junkAction.Icon />} onClick={a.toggleJunk}>
          {junkAction.label}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem
        icon={<trashAction.Icon />}
        variant={trashAction.variant}
        onClick={() => a.trash()}
      >
        {trashAction.label}
      </ContextMenuItem>
      {a.canDeleteForever ? (
        <ContextMenuItem icon={<Trash2Icon />} variant="destructive" onClick={onDeleteForever}>
          Delete forever…
        </ContextMenuItem>
      ) : null}
    </>
  );
}
