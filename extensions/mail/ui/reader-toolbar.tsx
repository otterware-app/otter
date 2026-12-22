import {
  ExtensionMenuActions,
  ExtensionToolbarActions,
} from "@otter/otter-web/extension-kit/extensions/slots";
import { SnoozeButton } from "./mail-schedule";
import { type ReactNode } from "react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArchiveXIcon,
  EllipsisIcon,
  FlagIcon,
  FolderIcon,
  ForwardIcon,
  MailIcon,
  MailOpenIcon,
  ReplyAllIcon,
  ReplyIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { LabelPickerMenu, LabelSubmenu } from "./label-picker-menu";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { ShortcutText, useShortcutLabel } from "@otter/otter-web/extension-kit/keybindings/store";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { type InlineMode } from "./compose/inline-composer";
import type { ReaderActions } from "./use-reader-actions";
import type { KeybindingCommand } from "@otter/otter-web/extension-kit/keybindings/commands";

type ToolbarProps = {
  actions: ReaderActions;
  compact: boolean;
  onReply: (mode: InlineMode) => void;
  onDelete: () => void;
  onOpenChat?: () => void;
  menuItems: ReactNode;
};

const RESTORE = {
  label: "Restore from Trash",
  command: "message.trash",
  Icon: RotateCcwIcon,
} as const;
const ARCHIVE = { label: "Archive", command: "message.archive", Icon: ArchiveIcon } as const;
const MOVE_TO_INBOX = {
  label: "Move to Inbox",
  command: "message.archive",
  Icon: ArchiveRestoreIcon,
} as const;

export function ReaderToolbar(props: ToolbarProps) {
  const { actions, compact, onReply } = props;
  const { capabilities, conversationId, extensionTarget, from } = actions;
  const { isTrashed, isFlagged, labelIds } = actions.view;
  const reply = {
    toSender: () => onReply("reply"),
    toAll: () => onReply("replyAll"),
    forward: () => onReply("forward"),
  };
  useCommandHandlers({
    "message.reply": reply.toSender,
    "message.replyAll": reply.toAll,
    "message.forward": reply.forward,
  });

  return (
    <>
      <div className="toolbar-group">
        <ToolbarButton
          label="Reply"
          command="message.reply"
          Icon={ReplyIcon}
          onClick={reply.toSender}
        />
        {compact ? null : (
          <>
            <ToolbarButton
              label="Reply all"
              command="message.replyAll"
              Icon={ReplyAllIcon}
              onClick={reply.toAll}
            />
            <ToolbarButton
              label="Forward"
              command="message.forward"
              Icon={ForwardIcon}
              onClick={reply.forward}
            />
          </>
        )}
      </div>
      <div className="toolbar-group">
        <ToolbarButton {...filingAction(actions)} />
        {!isTrashed && labelIds.includes("INBOX") ? (
          <SnoozeButton
            accountId={extensionTarget.accountId}
            threadId={conversationId}
            onDone={actions.snoozed}
          />
        ) : null}
        {isTrashed ? null : (
          <ToolbarButton
            label="Move to Trash"
            command="message.trash"
            Icon={Trash2Icon}
            onClick={actions.trash}
          />
        )}
        {compact ? null : (
          <>
            <LabelPickerMenu
              accountId={extensionTarget.accountId}
              threadId={conversationId}
              labelIds={labelIds}
              from={from}
            >
              <IconButton label={labelPickerName(capabilities)}>
                <FolderIcon className="size-4" />
              </IconButton>
            </LabelPickerMenu>
            <ToolbarButton
              label={flagLabel(actions)}
              command="message.star"
              Icon={FlagIcon}
              iconClassName={isFlagged ? "fill-current text-(--red)" : undefined}
              onClick={actions.toggleFlag}
            />
          </>
        )}
        <ExtensionToolbarActions target={extensionTarget} />
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton label="More actions" />}>
            <EllipsisIcon className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {compact ? (
              <CompactMenuItems
                actions={actions}
                onReplyAll={reply.toAll}
                onForward={reply.forward}
              />
            ) : null}
            <MoreMenuItems {...props} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}

function ToolbarButton({
  label,
  command,
  Icon,
  iconClassName,
  onClick,
}: {
  label: string;
  command: KeybindingCommand;
  Icon: LucideIcon;
  iconClassName?: string;
  onClick: () => void;
}) {
  return (
    <HintTooltip label={label} hint={<ShortcutText command={command} />} side="bottom">
      <IconButton label={label} onClick={onClick}>
        <Icon className={cn("size-4", iconClassName)} />
      </IconButton>
    </HintTooltip>
  );
}

function filingAction({ view, archiveSource, restore, archive }: ReaderActions) {
  if (view.isTrashed) return { ...RESTORE, onClick: restore };
  return { ...(archiveSource ? ARCHIVE : MOVE_TO_INBOX), onClick: archive };
}

function labelPickerName({ foldersAndCategories, multipleLabels }: ReaderActions["capabilities"]) {
  if (foldersAndCategories) return "Categorize";
  return multipleLabels ? "Label" : "Move to folder";
}

const flagLabel = ({ view }: ReaderActions) => (view.isFlagged ? "Unflag" : "Flag");

function CompactMenuItems({
  actions,
  onReplyAll,
  onForward,
}: {
  actions: ReaderActions;
  onReplyAll: () => void;
  onForward: () => void;
}) {
  const replyAllShortcut = useShortcutLabel("message.replyAll");
  const forwardShortcut = useShortcutLabel("message.forward");
  const flagShortcut = useShortcutLabel("message.star");
  const conversation = {
    accountId: actions.extensionTarget.accountId,
    threadId: actions.conversationId,
    labelIds: actions.view.labelIds,
  };
  return (
    <>
      <DropdownMenuItem icon={<ReplyAllIcon />} accelerator={replyAllShortcut} onClick={onReplyAll}>
        Reply all
      </DropdownMenuItem>
      <DropdownMenuItem icon={<ForwardIcon />} accelerator={forwardShortcut} onClick={onForward}>
        Forward
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <LabelSubmenu {...conversation} />
      {actions.capabilities.foldersAndCategories ? (
        <LabelSubmenu {...conversation} folders from={actions.from} />
      ) : null}
      <DropdownMenuItem icon={<FlagIcon />} accelerator={flagShortcut} onClick={actions.toggleFlag}>
        {flagLabel(actions)}
      </DropdownMenuItem>
    </>
  );
}

function MoreMenuItems({ actions, menuItems, onOpenChat, onDelete }: ToolbarProps) {
  const { isJunk, extensionTarget } = actions;
  const { isTrashed, isUnread } = actions.view;
  const junkShortcut = useShortcutLabel("message.junk");
  return (
    <>
      <DropdownMenuItem
        icon={isUnread ? <MailOpenIcon /> : <MailIcon />}
        onClick={actions.toggleRead}
      >
        {isUnread ? "Mark as read" : "Mark as unread"}
      </DropdownMenuItem>
      {menuItems}
      {isJunk || !isTrashed ? (
        <DropdownMenuItem
          icon={isJunk ? <ShieldCheckIcon /> : <ArchiveXIcon />}
          accelerator={junkShortcut}
          onClick={actions.toggleJunk}
        >
          {isJunk ? "Not junk" : "Move to junk"}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem icon={<AgentIcon />} onClick={() => onOpenChat?.()}>
        Chat about this with the agent
      </DropdownMenuItem>
      <ExtensionMenuActions target={extensionTarget} />
      {isTrashed || isJunk ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<Trash2Icon />} variant="destructive" onClick={onDelete}>
            Delete forever…
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}
