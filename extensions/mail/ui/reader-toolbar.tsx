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

type ToolbarProps = {
  actions: ReaderActions;
  compact: boolean;
  onReply: (mode: InlineMode) => void;
  onDelete: () => void;
  onOpenChat?: () => void;
  menuItems: ReactNode;
};

export function ReaderToolbar({
  actions,
  compact,
  onReply,
  onDelete,
  onOpenChat,
  menuItems,
}: ToolbarProps) {
  const { extensionTarget, conversationId, from, isJunk, archiveSource, view, capabilities } =
    actions;
  const { accountId } = extensionTarget;
  const { multipleLabels, foldersAndCategories } = capabilities;
  const { isTrashed, isUnread, isFlagged, labelIds: conversationLabelIds } = view;
  const junkShortcut = useShortcutLabel("message.junk");
  const replyAllShortcut = useShortcutLabel("message.replyAll");
  const forwardShortcut = useShortcutLabel("message.forward");
  const flagShortcut = useShortcutLabel("message.star");
  const handleReply = () => onReply("reply");
  const handleReplyAll = () => onReply("replyAll");
  const handleForward = () => onReply("forward");
  useCommandHandlers({
    "message.reply": handleReply,
    "message.replyAll": handleReplyAll,
    "message.forward": handleForward,
  });

  return (
    <>
      <div className="toolbar-group">
        <HintTooltip label="Reply" hint={<ShortcutText command="message.reply" />} side="bottom">
          <IconButton label="Reply" onClick={handleReply}>
            <ReplyIcon className="size-4" />
          </IconButton>
        </HintTooltip>
        {compact ? null : (
          <>
            <HintTooltip
              label="Reply all"
              hint={<ShortcutText command="message.replyAll" />}
              side="bottom"
            >
              <IconButton label="Reply all" onClick={handleReplyAll}>
                <ReplyAllIcon className="size-4" />
              </IconButton>
            </HintTooltip>
            <HintTooltip
              label="Forward"
              hint={<ShortcutText command="message.forward" />}
              side="bottom"
            >
              <IconButton label="Forward" onClick={handleForward}>
                <ForwardIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          </>
        )}
      </div>
      <div className="toolbar-group">
        {isTrashed ? (
          <HintTooltip
            label="Restore from Trash"
            hint={<ShortcutText command="message.trash" />}
            side="bottom"
          >
            <IconButton label="Restore from Trash" onClick={actions.restore}>
              <RotateCcwIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : archiveSource ? (
          <HintTooltip
            label="Archive"
            hint={<ShortcutText command="message.archive" />}
            side="bottom"
          >
            <IconButton label="Archive" onClick={actions.archive}>
              <ArchiveIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        ) : (
          <HintTooltip
            label="Move to Inbox"
            hint={<ShortcutText command="message.archive" />}
            side="bottom"
          >
            <IconButton label="Move to Inbox" onClick={actions.archive}>
              <ArchiveRestoreIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        )}
        {!isTrashed && conversationLabelIds.includes("INBOX") && (
          <SnoozeButton accountId={accountId} threadId={conversationId} onDone={actions.snoozed} />
        )}
        {isTrashed ? null : (
          <HintTooltip
            label="Move to Trash"
            hint={<ShortcutText command="message.trash" />}
            side="bottom"
          >
            <IconButton label="Move to Trash" onClick={actions.trash}>
              <Trash2Icon className="size-4" />
            </IconButton>
          </HintTooltip>
        )}
        {compact ? null : (
          <>
            <LabelPickerMenu
              accountId={accountId}
              threadId={conversationId}
              labelIds={conversationLabelIds}
              from={from}
            >
              <IconButton
                label={
                  foldersAndCategories ? "Categorize" : multipleLabels ? "Label" : "Move to folder"
                }
              >
                <FolderIcon className="size-4" />
              </IconButton>
            </LabelPickerMenu>
            <HintTooltip
              label={isFlagged ? "Unflag" : "Flag"}
              hint={<ShortcutText command="message.star" />}
              side="bottom"
            >
              <IconButton label={isFlagged ? "Unflag" : "Flag"} onClick={actions.toggleFlag}>
                <FlagIcon className={cn("size-4", isFlagged ? "fill-current text-(--red)" : "")} />
              </IconButton>
            </HintTooltip>
          </>
        )}

        <ExtensionToolbarActions target={extensionTarget} />
        <DropdownMenu>
          <DropdownMenuTrigger render={<IconButton label="More actions" />}>
            <EllipsisIcon className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {compact ? (
              <>
                <DropdownMenuItem
                  icon={<ReplyAllIcon />}
                  accelerator={replyAllShortcut}
                  onClick={handleReplyAll}
                >
                  Reply all
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<ForwardIcon />}
                  accelerator={forwardShortcut}
                  onClick={handleForward}
                >
                  Forward
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <LabelSubmenu
                  accountId={accountId}
                  threadId={conversationId}
                  labelIds={conversationLabelIds}
                />
                {foldersAndCategories ? (
                  <LabelSubmenu
                    accountId={accountId}
                    threadId={conversationId}
                    labelIds={conversationLabelIds}
                    folders
                    from={from}
                  />
                ) : null}
                <DropdownMenuItem
                  icon={<FlagIcon />}
                  accelerator={flagShortcut}
                  onClick={actions.toggleFlag}
                >
                  {isFlagged ? "Unflag" : "Flag"}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem
              icon={isUnread ? <MailOpenIcon /> : <MailIcon />}
              onClick={actions.toggleRead}
            >
              {isUnread ? "Mark as read" : "Mark as unread"}
            </DropdownMenuItem>
            {menuItems}
            {isJunk ? (
              <DropdownMenuItem
                icon={<ShieldCheckIcon />}
                accelerator={junkShortcut}
                onClick={actions.toggleJunk}
              >
                Not junk
              </DropdownMenuItem>
            ) : isTrashed ? null : (
              <DropdownMenuItem
                icon={<ArchiveXIcon />}
                accelerator={junkShortcut}
                onClick={actions.toggleJunk}
              >
                Move to junk
              </DropdownMenuItem>
            )}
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
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}
