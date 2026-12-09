import { useHandlers, useLatest } from "@otter/client/use-latest";
import { ExtensionContextMenuActions } from "../extensions/slots";
import { inNewWindow } from "../new-window-click";
import { PLACE } from "../place-menu";
import type React from "react";
import type { ReactNode } from "react";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  OPEN_MESSAGES_WITH_ARROWS,
  GROUP_MESSAGES_BY_DAY,
  FULL_WIDTH_ROWS,
  useInterfaceToggle,
  useUnreadStyle,
} from "../theme/interface-settings";
import type { UnreadStyle } from "@otter/client/mail/unread-style";
import { Dialog } from "@otter/ui/components/dialog";
import { EmptyState } from "@otter/ui/components/empty-state";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { Text } from "@otter/ui/components/text";
import { SnoozeDialog } from "./mail-schedule";
import { toast } from "@otter/ui/components/toast";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ClockIcon,
  ArchiveXIcon,
  FlagIcon,
  ListFilterIcon,
  MailIcon,
  MailOpenIcon,
  RotateCcwIcon,
  InboxIcon,
  SearchIcon,
  SearchXIcon,
  ShieldCheckIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
  CircleChevronDownIcon,
  ChevronDownIcon,
  PaperclipIcon,
  ListChecksIcon,
} from "lucide-react";
import { AgentIcon } from "../agent/agent-icon";
import { useQueryClient } from "@tanstack/react-query";
import { mailApi } from "@otter/client/mail/api";
import {
  prefetchMessage,
  queryKeys,
  threadQuery,
  useMessages,
  useCombinedMessages,
  useCombinedCounts,
  useDebouncedValue,
  useMailSearch,
  useSearchMessages,
  useModifyMessage,
  useModifyThread,
  useTrashMessage,
  useTrashThread,
  useDiscardThreadDrafts,
  useUntrashMessage,
  useUntrashThread,
  useThreads,
  useAllAccountLabels,
  useDeleteThreadsForever,
  useLabelResolver,
  useLabels,
  useSyncAccountLabels,
  useAccounts,
} from "@otter/client/mail/hooks";
import { LabelChip, InboxChip, ImportantMarker } from "./label-chip";
import { SenderAvatar } from "./sender-avatar";
import { SignedOutMailbox } from "./signed-out-mailbox";
import { LabelOverlay, type LabelOverlayMode } from "./label-overlay";
import { useCapabilities } from "@otter/client/mail/capabilities";
import { actedFrom, archiveFrom, moveToFolder } from "@otter/client/mail/archive";
import { renderLabelChoices, useLabelChoices } from "./label-picker-menu";
import { isTypingTarget } from "./keyboard";
import { useCommandHandlers } from "../keybindings/dispatch";
import { SearchEmptyState, SearchHeader } from "./search-header";
import { ALL_MAIL_LABEL_ID, folderName, labelDisplayName } from "@otter/client/mail/label-names";
import { decodeEntities } from "./text";
import {
  parseAddressEntry,
  senderFirstName,
  senderLabel,
  splitAddressList,
} from "@otter/client/mail/address";
import { addressesOf } from "@otter/client/mail/send-from";
import type { MailAccount, MailLabel, MessageSummary } from "@otter/client/mail/types";
import { formatRelativeDate } from "@otter/client/mail/format";
import {
  groupMessagesByDay,
  isJunk,
  resolveCombinedMeta,
  rowLabels,
  type CombinedList,
  type CombinedMeta,
  type MessageDay,
  type ResolveLabel,
} from "@otter/client/mail/rows";
import { pickAdvanceTarget } from "@otter/client/mail/advance-direction";
import { beginUndoGroup, clearUndo } from "@otter/client/mail/undo";
import { isMoveSourceLabel, setThreadDragImage, writeThreadDrag } from "./thread-drag";
import { isModClick } from "../keybindings/keys";
import { ShortcutText } from "../keybindings/store";
import { onePerConversation } from "@otter/client/mail/list-keys";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
} from "@otter/ui/components/context-menu";
import { Button, IconButton } from "@otter/ui/components/button";
import { chipVariants } from "@otter/ui/components/chip";
import { Spinner } from "@otter/ui/components/spinner";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

type MessageListProps = {
  headerTrailing?: ReactNode;
  headerLeading?: ReactNode;
  accountId: string;
  alias?: string;
  labelId: string;
  combined: CombinedList | null;
  accountIds: string[];
  accounts: MailAccount[];
  selectedMessageId: string | null;
  focusedMessageId: string | null;
  onSelectMessage: (
    messageId: string,
    accountId: string,
    focusId?: string,
    options?: { autoFocusDraft?: boolean },
  ) => void;
  onDeselect: () => void;
  advanceRef: React.MutableRefObject<(fromMessageId: string) => boolean>;
  onSelectionChange?: (rows: MessageSummary[]) => void;
  onOpenChat?: () => void;
  onGlobalSearch?: (q?: string) => void;

  search?: SearchMode;
};

export type SearchMode = {
  query: string;
  accountIds: string[];
  onQueryChange: (q: string) => void;
  onCommit: (q: string) => void;
  onExit: () => void;
  onScope: (accountIds: string[]) => void;
  focusRef: React.RefObject<HTMLInputElement | null>;
  messageOpen: boolean;
};

const DAY_HEADER_FORMAT_SAME_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const DAY_HEADER_FORMAT_OTHER_YEAR = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

function MessageDayGroup({
  group,
  collapsed,
  onToggle,
  children,
}: {
  group: MessageDay;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const bodyId = useId();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayMs = today.getTime();
  const yesterdayMs = todayMs - 86_400_000;
  const date = new Date(group.day);
  const label =
    group.day === todayMs
      ? "Today"
      : group.day === yesterdayMs
        ? "Yesterday"
        : date.getFullYear() === today.getFullYear()
          ? DAY_HEADER_FORMAT_SAME_YEAR.format(date)
          : DAY_HEADER_FORMAT_OTHER_YEAR.format(date);
  const unread = group.messages.filter((message) => message.threadUnread ?? message.unread).length;
  return (
    <section data-message-day={group.day}>
      {/* Linear's group heading: text only, so it doesn't read as another
          card among unread mail; opaque below so rows scroll under. */}
      <h3 className="sticky top-0 z-10 bg-canvas p-1">
        <button
          type="button"
          data-message-day-header=""
          aria-label={`${label}, ${group.messages.length} conversation${group.messages.length === 1 ? "" : "s"}${unread > 0 ? `, ${unread} unread` : ""}`}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={onToggle}
          className="group/day flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground group-hover/day:text-foreground",
              collapsed && "-rotate-90",
            )}
          />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{label}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground group-hover/day:text-foreground">
            {group.messages.length}
            {unread > 0 ? ` · ${unread} unread` : null}
          </span>
        </button>
      </h3>
      <div id={bodyId} hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

const CONTEXT_MENU_KIT = {
  Item: ContextMenuItem,
  CheckboxItem: ContextMenuCheckboxItem,
  Sub: ContextMenuSub,
  Separator: ContextMenuSeparator,
};

type MessageRowProps = {
  message: MessageSummary;
  selected: boolean;
  checked: boolean;
  selecting: boolean;
  onToggleChecked: () => void;
  /** Right-clicking a checked row acts on the whole selection. */
  selectionMenu?: ReactNode;
  onRowClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  /** Where the row goes: its conversation. */
  onOpen: () => void;
  accountId: string;
  /** The owning mailbox's addresses, its send-as ones too: "me" among the senders. */
  ownAddresses: string[];
  resolveLabel: ResolveLabel;
  combinedMeta: CombinedMeta | null;
  showInboxChip: boolean;
  archiveFrom: (labelIds: string[]) => string | null;
  viewLabelIds: ReadonlySet<string>;
  onDeleteForever: () => void;
  onChatAgent: () => void;
  onSelectAll: () => void;
  /** Closes the reader — used after marking the open row unread, so the
      reader's auto mark-read doesn't immediately undo it (Gmail does this too). */
  onDeselect: () => void;
  /** When it's the open conversation: opens the next one, or closes the reader, as it leaves the list. */
  onAdvance: () => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  onDragStart: (e: React.DragEvent<HTMLButtonElement>) => void;
  onPrefetch: () => void;
  unreadStyle: UnreadStyle;
};

type RowHandlers = {
  toggleChecked: (id: string) => void;
  toggleExpanded: (m: MessageSummary) => void;
  dragStart: (e: React.DragEvent, m: MessageSummary) => void;
  rowClick: (e: React.MouseEvent, m: MessageSummary) => void;
  open: (m: MessageSummary) => void;
  prefetch: (m: MessageSummary) => void;
  deleteForever: (m: MessageSummary) => void;
  deselect: () => void;
  advance: (m: MessageSummary) => void;
  chatAgent: (m: MessageSummary) => void;
  selectAll: () => void;
};

/** A row that re-renders only when its own props change: selecting a message, or a pane
 *  sliding open, re-renders the list but not every row. */
const ListRow = memo(function ListRow({
  handlers: h,
  combined,
  accounts,
  ...props
}: Omit<
  MessageRowProps,
  | "combinedMeta"
  | "onToggleChecked"
  | "onToggleExpanded"
  | "onDragStart"
  | "onRowClick"
  | "onOpen"
  | "onPrefetch"
  | "onDeleteForever"
  | "onDeselect"
  | "onAdvance"
  | "onChatAgent"
  | "onSelectAll"
> & {
  handlers: RowHandlers;
  combined: CombinedList | null;
  accounts: MailAccount[];
}) {
  const { message } = props;
  return (
    <MessageRow
      {...props}
      combinedMeta={resolveCombinedMeta(message, combined, accounts)}
      onToggleChecked={() => h.toggleChecked(message.id)}
      onToggleExpanded={() => h.toggleExpanded(message)}
      onDragStart={(e) => h.dragStart(e, message)}
      onRowClick={(e) => h.rowClick(e, message)}
      onOpen={() => h.open(message)}
      onPrefetch={() => h.prefetch(message)}
      onDeleteForever={() => h.deleteForever(message)}
      onDeselect={h.deselect}
      onAdvance={() => h.advance(message)}
      onChatAgent={() => h.chatAgent(message)}
      onSelectAll={h.selectAll}
    />
  );
});

type RowActionsParams = Pick<
  MessageRowProps,
  "message" | "selected" | "accountId" | "archiveFrom" | "viewLabelIds" | "onDeselect" | "onAdvance"
>;

/** What a row's labels say it can do. */
function rowState({ message, accountId, archiveFrom, viewLabelIds }: RowActionsParams) {
  const labelIds = rowLabels(message);
  const trashed = labelIds.includes("TRASH");
  const discards = viewLabelIds.has("DRAFT") && !trashed;
  return {
    ownerAccountId: message.accountId ?? accountId,
    threadId: message.threadId || message.id,
    labelIds,
    unread: message.threadUnread ?? message.unread,
    // Flagged while any of its messages is, as Outlook and Gmail show a conversation.
    flagged: message.threadStarred ?? message.starred,
    junk: isJunk(labelIds, viewLabelIds.has("SPAM")),
    inInbox: labelIds.includes("INBOX"),
    archiveSource: archiveFrom(labelIds),
    trashed,
    trashLabel: trashed ? "Restore from trash" : discards ? "Discard draft" : "Move to trash",
  };
}

/**
 * A row's actions, for the parts that act: the hover actions while the pointer is on it, its
 * menu while open, its flag. Not every row of a long list holding its own mutations.
 */
function useRowActions(params: RowActionsParams) {
  const { message, selected, viewLabelIds, onDeselect, onAdvance } = params;
  const modifyMessage = useModifyMessage();
  const modifyThread = useModifyThread();
  const trashThread = useTrashThread();
  const discardDrafts = useDiscardThreadDrafts();
  const untrashThread = useUntrashThread();
  const state = rowState(params);
  const { ownerAccountId, threadId, flagged, junk, archiveSource, trashed } = state;
  const from = actedFrom(viewLabelIds);
  const discards = viewLabelIds.has("DRAFT") && !trashed;

  const toggleRead = () => {
    console.log("[MessageList:toggleRead]", { threadId, isUnread: state.unread });
    if (state.unread) {
      void modifyThread.mutateAsync({
        accountId: ownerAccountId,
        threadId,
        removeLabelIds: ["UNREAD"],
      });
    } else {
      void modifyMessage.mutateAsync({
        accountId: ownerAccountId,
        messageId: message.id,
        addLabelIds: ["UNREAD"],
      });
      if (selected) onDeselect();
    }
  };

  const toggleJunk = () => {
    console.log("[MessageList:junkToggle]", { threadId, junk });
    void modifyThread.mutateAsync({
      accountId: ownerAccountId,
      threadId,
      addLabelIds: junk ? ["INBOX"] : ["SPAM"],
      removeLabelIds: junk ? ["SPAM"] : ["INBOX"],
      from,
    });
  };

  const toggleStar = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    console.log("[MessageList:starToggle]", { messageId: message.id, flagged });
    if (flagged) {
      void modifyThread.mutateAsync({
        accountId: ownerAccountId,
        threadId,
        removeLabelIds: ["STARRED"],
      });
    } else {
      void modifyMessage.mutateAsync({
        accountId: ownerAccountId,
        messageId: message.id,
        addLabelIds: ["STARRED"],
      });
    }
  };

  const archive = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    console.log("[MessageList:archiveToggle]", { threadId, archiveSource });
    if (archiveSource) onAdvance();
    void modifyThread.mutateAsync({
      accountId: ownerAccountId,
      threadId,
      addLabelIds: archiveSource ? undefined : ["INBOX"],
      removeLabelIds: archiveSource ? [archiveSource] : undefined,
      from,
    });
  };

  const trash = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    console.log("[MessageList:trashToggle]", { threadId, trashed });
    if (trashed) {
      void untrashThread.mutateAsync({ accountId: ownerAccountId, threadId });
      return;
    }
    onAdvance();
    if (discards) {
      void discardDrafts.mutateAsync({ accountId: ownerAccountId, threadId });
      return;
    }
    void trashThread.mutateAsync({ accountId: ownerAccountId, threadId, from });
  };

  return { ...state, from, toggleRead, toggleJunk, toggleStar, archive, trash };
}

function MessageRow({
  message,
  selected,
  checked,
  selecting,
  onToggleChecked,
  selectionMenu,
  onRowClick,
  onOpen,
  accountId,
  ownAddresses,
  resolveLabel,
  combinedMeta,
  showInboxChip,
  archiveFrom,
  viewLabelIds,
  onDeleteForever,
  onChatAgent,
  onSelectAll,
  onDeselect,
  onAdvance,
  expanded,
  onToggleExpanded,
  onDragStart,
  onPrefetch,
  unreadStyle,
}: MessageRowProps) {
  const actionParams = {
    message,
    selected,
    accountId,
    archiveFrom,
    viewLabelIds,
    onDeselect,
    onAdvance,
  };
  const { ownerAccountId, labelIds, unread, flagged } = rowState(actionParams);
  const look = UNREAD_LOOKS[unreadStyle];
  // The hover actions mount with the pointer on the row: they're hidden until then anyway.
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const threadCount = message.threadCount ?? 1;

  const messageLabels = labelIds
    .filter((id) => !viewLabelIds.has(id))
    .map((id) => resolveLabel(ownerAccountId, id))
    .filter((l): l is MailLabel => l != null && l.type === "user");
  const MAX_CHIPS = 2;
  const shownLabels = messageLabels.slice(0, MAX_CHIPS);
  const hiddenLabelCount = messageLabels.length - shownLabels.length;

  const rowRef = useRef<HTMLButtonElement>(null);

  const isDraft = message.labelIds.includes("DRAFT");
  // A conversation is named by everyone who wrote in it, as in Gmail, with its draft after them;
  // a draft is named by whom it's to in Drafts, or while no one has written yet.
  const writers = message.threadSenders ?? [];
  const draftRow = isDraft && (writers.length === 0 || viewLabelIds.has("DRAFT"));
  const draftRecipients = draftRow ? splitAddressList(message.to).map(parseAddressEntry) : [];
  const draftTo = draftRecipients
    .map(({ name, email }) => name || email.split("@")[0])
    .filter(Boolean)
    .join(", ");
  const isMe = (email: string) => ownAddresses.some((a) => a.toLowerCase() === email.toLowerCase());
  const writersText =
    writers.length === 1
      ? senderLabel(writers[0].name, writers[0].email, ownerAccountId)
      : (writers.length > 3 ? [writers[0], null, ...writers.slice(-2)] : writers)
          .map((w) => (!w ? "…" : isMe(w.email) ? "me" : senderFirstName(w.name, w.email)))
          .join(", ");
  const person = draftRecipients[0]?.email
    ? draftRecipients[0]
    : (writers.findLast((w) => !isMe(w.email)) ?? {
        name: message.fromName,
        email: message.fromEmail,
      });

  return (
    <div
      className="group/row relative"
      onPointerEnter={() => {
        setHovered(true);
        onPrefetch();
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <ContextMenuTrigger
          render={
            <button
              ref={rowRef}
              type="button"
              data-message-row=""
              data-message-id={message.id}
              {...PLACE}
              data-draft={isDraft || undefined}
              data-flagged={flagged || undefined}
              data-unread={unread || undefined}
              data-read={!unread || undefined}
              data-selected={selected || undefined}
              data-checked={checked || undefined}
              onPointerDown={onPrefetch}
              onClick={onRowClick}
              draggable
              onDragStart={onDragStart}
              // shift-click must not start a text selection
              onMouseDown={(e) => {
                if (e.shiftKey) e.preventDefault();
              }}
              className={[
                "message-list-row group relative flex w-full cursor-pointer select-none flex-col overflow-hidden pl-5 pr-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                selected
                  ? "bg-sidebar-row-active"
                  : checked
                    ? "bg-sidebar-row-hover"
                    : !unread && look.shadeRead
                      ? "bg-accent-surface group-hover/row:bg-sidebar-row-selected"
                      : "group-hover/row:bg-sidebar-row-hover",
                unread && look.marker === "bar" ? UNREAD_BAR : "",
              ].join(" ")}
            />
          }
        >
          <div className="message-list-row-header flex h-5 items-center justify-between gap-2">
            <span className="message-list-sender flex min-w-0 flex-1 items-center gap-1.5">
              {/* T3 Code's thread row: who it's from is a small picture on the
                  name's line. New mail's dot sits centered in the gutter before
                  it, clear of the card's edge, so pictures stay aligned. */}
              <span className="relative flex shrink-0">
                {unread && !selected && look.marker === "dot" ? (
                  <span
                    className="absolute -left-3.5 top-1/2 size-2 -translate-y-1/2 rounded-full bg-primary"
                    aria-hidden
                  />
                ) : null}
                <SenderAvatar
                  name={person.name}
                  email={person.email}
                  accountId={ownerAccountId}
                  size="xs"
                  className={selecting || checked ? "invisible" : "group-hover/row:invisible"}
                />
                <span
                  role="checkbox"
                  tabIndex={-1}
                  aria-checked={checked}
                  aria-label={checked ? "Deselect" : "Select"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleChecked();
                  }}
                  className={cn(
                    "absolute inset-0 flex items-center justify-center rounded-sm border before:absolute before:-inset-1.5",
                    checked
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-canvas text-transparent hover:border-muted-foreground",
                    !selecting && !checked && "invisible group-hover/row:visible",
                  )}
                >
                  <CheckIcon className="size-3" strokeWidth={3} />
                </span>
              </span>
              {draftRow ? (
                <span className="shrink-0 text-xs font-medium text-destructive-foreground">
                  Draft
                </span>
              ) : null}
              <span
                className={cn(
                  "message-list-sender-name min-w-0 truncate text-xs",
                  !draftRow && unread ? look.sender : look.readSender,
                )}
              >
                {draftRow
                  ? draftTo
                    ? `to ${draftTo}`
                    : ""
                  : writersText || senderLabel(message.fromName, message.fromEmail, ownerAccountId)}
              </span>
              {!draftRow && labelIds.includes("DRAFT") ? (
                <span className="shrink-0 text-xs font-medium text-destructive-foreground">
                  Draft
                </span>
              ) : null}
              {/* After the name, so every sender starts at the same place. */}
              {labelIds.includes("IMPORTANT") ? <ImportantMarker muted /> : null}
            </span>
            <div className="message-list-meta flex shrink-0 items-center gap-1.5">
              {threadCount > 1 ? (
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label={expanded ? "Hide messages" : `Show ${threadCount} messages`}
                  aria-expanded={expanded}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpanded();
                  }}
                  className="-my-0.5 flex items-center gap-0.5 rounded-sm px-0.5 text-xs tabular-nums text-muted-foreground hover:text-foreground"
                >
                  {threadCount}
                  <CircleChevronDownIcon
                    className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
                  />
                </span>
              ) : null}
              {/* Across mailboxes, whose it is: its color by the time, apart
                  from the unread dot. */}
              {combinedMeta ? (
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: combinedMeta.accountColor }}
                  title={combinedMeta.accountName}
                  aria-label={combinedMeta.accountName}
                />
              ) : null}
              <span
                className={cn("text-xs tabular-nums", unread ? look.time : "text-muted-foreground")}
              >
                {formatRelativeDate(message.date)}
              </span>
            </div>
          </div>
          <div className="message-list-preview mt-1 flex min-w-0 flex-col gap-0.5">
            <span
              className={cn(
                "message-list-subject truncate text-sm font-reading",
                unread ? look.subject : look.readSubject,
              )}
            >
              {message.subject || "(no subject)"}
            </span>
            <span className="message-list-snippet truncate text-xs text-muted-foreground">
              {decodeEntities(message.snippet) || " "}
            </span>
          </div>
          {/* Chips only when they add something beyond the current view. */}
          {(showInboxChip && labelIds.includes("INBOX")) || shownLabels.length > 0 ? (
            <div className="message-list-labels mt-1.5 flex h-5 items-center gap-1 overflow-hidden">
              {showInboxChip && labelIds.includes("INBOX") ? (
                <InboxChip selected={selected} />
              ) : null}
              {shownLabels.map((label) => (
                <LabelChip key={label.id} label={label} selected={selected} />
              ))}
              {hiddenLabelCount > 0 ? (
                <span className="text-2xs tabular-nums text-muted-foreground">
                  +{hiddenLabelCount}
                </span>
              ) : null}
            </div>
          ) : null}
        </ContextMenuTrigger>
        {flagged ? <RowFlag {...actionParams} /> : null}
        {selecting || !hovered ? null : (
          <RowHoverActions {...actionParams} onSnooze={() => setSnoozeOpen(true)} />
        )}
        <ContextMenuContent>
          {menuOpen
            ? (selectionMenu ?? (
                <RowMenu
                  {...actionParams}
                  onOpen={onOpen}
                  onSelectAll={onSelectAll}
                  onChatAgent={onChatAgent}
                  onSnooze={() => setSnoozeOpen(true)}
                  onDeleteForever={onDeleteForever}
                />
              ))
            : null}
        </ContextMenuContent>
      </ContextMenu>
      {snoozeOpen && (
        <SnoozeDialog
          accountId={ownerAccountId}
          threadId={message.threadId || message.id}
          onClose={() => setSnoozeOpen(false)}
          onDone={onAdvance}
        />
      )}
    </div>
  );
}

/** How unread mail stands out in the list (Settings → Appearance → Unread mail). */
const UNREAD_LOOKS: Record<
  UnreadStyle,
  {
    marker: "dot" | "bar" | null;
    sender: string;
    subject: string;
    time: string;
    readSender: string;
    readSubject: string;
    shadeRead?: true;
  }
> = {
  dot: {
    marker: "dot",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-foreground",
    time: "font-medium text-primary",
    readSender: "text-muted-foreground",
    readSubject: "text-foreground/70",
  },
  bar: {
    marker: "bar",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-foreground",
    time: "font-medium text-foreground",
    readSender: "text-muted-foreground",
    readSubject: "text-foreground/70",
  },
  color: {
    marker: "dot",
    sender: "font-semibold text-foreground",
    subject: "font-semibold text-primary",
    time: "font-semibold text-primary",
    readSender: "text-foreground",
    readSubject: "text-foreground",
  },
  shade: {
    marker: null,
    sender: "font-bold text-foreground",
    subject: "font-bold text-foreground",
    time: "font-bold text-foreground",
    readSender: "text-foreground",
    readSubject: "text-foreground",
    shadeRead: true,
  },
};

const UNREAD_BAR =
  "before:absolute before:inset-y-2 before:left-1.5 before:w-[3px] before:rounded-full before:bg-primary";

function RowFlag(params: RowActionsParams) {
  const { toggleStar } = useRowActions(params);
  return (
    <button type="button" onClick={toggleStar} className="message-list-flag" aria-label="Unflag">
      <FlagIcon className="size-4 fill-current text-(--red)" />
    </button>
  );
}

function RowHoverActions({ onSnooze, ...params }: RowActionsParams & { onSnooze: () => void }) {
  const a = useRowActions(params);
  return (
    <div className="message-list-hover-actions surface-glass invisible absolute right-3 bottom-2 z-[2] flex items-center gap-0.5 rounded-pill p-0.5 group-hover/row:visible [&_[data-slot=button]]:rounded-pill">
      {a.trashed || a.junk ? null : (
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
      {a.inInbox && !a.trashed && !a.junk ? (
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

function RowMenu({
  onOpen,
  onSelectAll,
  onChatAgent,
  onSnooze,
  onDeleteForever,
  ...params
}: RowActionsParams & {
  onOpen: () => void;
  onSelectAll: () => void;
  onChatAgent: () => void;
  onSnooze: () => void;
  onDeleteForever: () => void;
}) {
  const a = useRowActions(params);
  const { message } = params;
  const choice = { accountId: a.ownerAccountId, threadId: a.threadId, labelIds: a.labelIds };
  const labelChoices = useLabelChoices(choice);
  const folderChoices = useLabelChoices({ ...choice, folders: true, from: a.from });
  return (
    <>
      <ContextMenuItem onClick={() => inNewWindow(onOpen)}>Open in New Window</ContextMenuItem>
      <ContextMenuItem onClick={onSelectAll}>Select all</ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={a.toggleRead}>
        {a.unread ? "Mark as read" : "Mark as unread"}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => a.toggleStar()}>
        {a.flagged ? "Unflag" : "Flag"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={onChatAgent}>Open in agent chat</ContextMenuItem>
      <ExtensionContextMenuActions
        target={{ accountId: a.ownerAccountId, messageId: message.id, subject: message.subject }}
      />
      <ContextMenuSeparator />
      <ContextMenuSub label={labelChoices.title}>
        {renderLabelChoices(labelChoices, CONTEXT_MENU_KIT)}
      </ContextMenuSub>
      {labelChoices.alsoFolders ? (
        <ContextMenuSub label={folderChoices.title}>
          {renderLabelChoices(folderChoices, CONTEXT_MENU_KIT)}
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      {a.trashed || a.junk ? null : (
        <ContextMenuItem onClick={() => a.archive()}>
          {a.archiveSource ? "Archive" : "Move to inbox"}
        </ContextMenuItem>
      )}
      {a.inInbox && !a.trashed && !a.junk && (
        <ContextMenuItem onClick={onSnooze}>Snooze…</ContextMenuItem>
      )}
      {a.trashed ? null : (
        <ContextMenuItem onClick={a.toggleJunk}>
          {a.junk ? "Not junk" : "Move to junk"}
        </ContextMenuItem>
      )}
      {a.trashed ? (
        <ContextMenuItem onClick={() => a.trash()}>Restore from trash</ContextMenuItem>
      ) : (
        <ContextMenuItem variant="destructive" onClick={() => a.trash()}>
          {a.trashLabel}
        </ContextMenuItem>
      )}
      {a.trashed || a.junk ? (
        <ContextMenuItem variant="destructive" onClick={onDeleteForever}>
          Delete forever…
        </ContextMenuItem>
      ) : null}
    </>
  );
}

function ThreadMessageRow({
  message,
  selected,
  onClick,
}: {
  message: MessageSummary;
  selected: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const row = ref.current;
    if (selected && row && !row.closest("[inert]"))
      row.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [selected]);
  const isDraft = message.labelIds.includes("DRAFT");
  const look = UNREAD_LOOKS[useUnreadStyle()];
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      {...PLACE}
      data-read={!message.unread || undefined}
      data-selected={selected || undefined}
      className={cn(
        "message-list-thread-row group relative flex w-full cursor-pointer select-none flex-col gap-0.5 rounded-lg py-2 pr-3 pl-8.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        selected
          ? "bg-sidebar-row-active"
          : !message.unread && look.shadeRead
            ? "bg-accent-surface hover:bg-sidebar-row-selected"
            : "hover:bg-sidebar-row-hover",
        message.unread && look.marker === "bar" && UNREAD_BAR,
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="relative flex min-w-0 items-center gap-1.5">
          {message.unread && !selected && look.marker === "dot" ? (
            <span
              className="absolute -left-3.5 top-1/2 size-2 -translate-y-1/2 rounded-full bg-primary"
              aria-hidden
            />
          ) : null}
          {isDraft ? (
            <span className="shrink-0 text-xs font-medium text-destructive-foreground">Draft</span>
          ) : null}
          <span
            className={cn(
              "message-list-sender-name min-w-0 truncate text-xs",
              message.unread ? look.sender : "text-foreground",
            )}
          >
            {senderLabel(message.fromName, message.fromEmail, message.accountId)}
          </span>
        </span>
        <span
          className={cn(
            "shrink-0 text-xs tabular-nums",
            message.unread ? look.time : "text-muted-foreground",
          )}
        >
          {formatRelativeDate(message.date)}
        </span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="message-list-snippet min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {decodeEntities(message.snippet) || " "}
        </span>
        {message.hasAttachments ? (
          <PaperclipIcon className="size-3 shrink-0 text-faint-foreground" aria-hidden />
        ) : null}
      </span>
    </button>
  );
}

function UnreadFilterIcon({ on, className }: { on: boolean; className?: string }) {
  return on ? (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path
        fillRule="evenodd"
        d="M12 1a11 11 0 1 1 0 22 11 11 0 0 1 0-22ZM7.5 8a1 1 0 0 0 0 2h9a1 1 0 0 0 0-2h-9Zm2 3.5a1 1 0 0 0 0 2h5a1 1 0 0 0 0-2h-5ZM11 15a1 1 0 0 0 0 2h2a1 1 0 0 0 0-2h-2Z"
      />
    </svg>
  ) : (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden
      className={className}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M7.5 9h9M9.5 12.5h5M11 16h2" />
    </svg>
  );
}

function formatMailboxSummary(total: number, unread: number): string {
  const messages = `${total.toLocaleString()} message${total === 1 ? "" : "s"}`;
  return unread > 0 ? `${messages} · ${unread.toLocaleString()} unread` : messages;
}

function MessageListView({
  headerLeading,
  headerTrailing,
  accountId,
  alias,
  labelId,
  combined,
  accountIds,
  accounts,
  selectedMessageId: openMessageId,
  focusedMessageId: openFocusedMessageId,
  onSelectMessage,
  onDeselect,
  advanceRef,
  onSelectionChange,
  onOpenChat,
  onGlobalSearch,
  search,
}: MessageListProps) {
  const groupByDay = useInterfaceToggle(GROUP_MESSAGES_BY_DAY);
  const fullWidthRows = useInterfaceToggle(FULL_WIDTH_ROWS);
  const openMessagesWithArrows = useInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS);
  const qc = useQueryClient();
  const unreadStyle = useUnreadStyle();
  const [cursor, setCursor] = useState<{ messageId: string; focusId?: string } | null>(null);
  const selectedMessageId = openMessageId ?? cursor?.messageId ?? null;
  const focusedMessageId = openMessageId ? openFocusedMessageId : (cursor?.focusId ?? null);
  const [collapsedDays, setCollapsedDays] = useState<ReadonlySet<number>>(new Set());
  const isCombined = combined != null;
  const signedOutAccount = useAccounts().data?.find(
    (account) => account.id === accountId && account.signedOut,
  );
  const viewKey = `${accountId}:${alias ?? ""}:${labelId}:${combined?.id ?? ""}`;
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  const [mailboxMode, setMailboxMode] = useState<"all" | "unread">("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [filterStarred, setFilterStarred] = useState(false);
  const [filterAttachments, setFilterAttachments] = useState(false);
  const filterInputRef = useRef<HTMLInputElement>(null);
  if (viewKey !== prevViewKey) {
    setPrevViewKey(viewKey);
    if (filterOpen) setFilterOpen(false);
    if (filterText) setFilterText("");
    if (filterStarred) setFilterStarred(false);
    if (filterAttachments) setFilterAttachments(false);
  }
  const unreadOnly = mailboxMode === "unread" && !search;
  const trimmedFilterText = filterText.trim();
  const debouncedFilterText = useDebouncedValue(trimmedFilterText, 120);
  const hasViewFilterChips = filterStarred || filterAttachments;
  const viewFiltering = !search && (debouncedFilterText.length > 0 || hasViewFilterChips);

  const globalSearching = search !== undefined;
  const searching = globalSearching;
  const liveSearchQuery = search?.query.trim() ?? "";
  const [committedQuery, setCommittedQuery] = useState("");
  const debouncedLocalQuery = useDebouncedValue(liveSearchQuery, 120);
  const debouncedRemoteQuery = useDebouncedValue(liveSearchQuery, 380);
  const remoteQuery = committedQuery === liveSearchQuery ? liveSearchQuery : debouncedRemoteQuery;
  const searchQuery = liveSearchQuery;

  const accountMessages = useMessages(
    isCombined || searching || viewFiltering ? null : accountId,
    labelId,
    alias,
  );
  const combinedMessages = useCombinedMessages(
    combined?.rules ?? [],
    isCombined && !searching && !viewFiltering,
  );
  const viewFilterScope = useMemo(
    () => ({
      labelId: isCombined ? undefined : labelId,
      rules: combined?.rules,
      unread: unreadOnly || undefined,
      starred: filterStarred || undefined,
      hasAttachments: filterAttachments || undefined,
    }),
    [isCombined, labelId, combined?.rules, unreadOnly, filterStarred, filterAttachments],
  );
  const viewFilterMessages = useSearchMessages(
    debouncedFilterText,
    isCombined ? null : (alias ?? accountId),
    viewFiltering,
    viewFilterScope,
  );
  const localSearch = useMailSearch(
    debouncedLocalQuery,
    search?.accountIds ?? [],
    globalSearching,
    true,
  );
  const remoteSearch = useMailSearch(remoteQuery, search?.accountIds ?? [], globalSearching, false);
  const remoteReady =
    globalSearching &&
    Boolean(liveSearchQuery) &&
    remoteQuery === liveSearchQuery &&
    remoteSearch.data !== undefined;
  const remotePending =
    globalSearching &&
    Boolean(liveSearchQuery) &&
    (!remoteReady || (remoteSearch.isFetching && !remoteSearch.isFetchingNextPage));
  const messagesQuery = globalSearching
    ? remoteReady
      ? remoteSearch
      : localSearch
    : viewFiltering
      ? viewFilterMessages
      : isCombined
        ? combinedMessages
        : accountMessages;

  const resolveLabel = useLabelResolver(isCombined ? accountIds : [accountId]);
  const listLabel = isCombined || searching ? undefined : resolveLabel(accountId, labelId);
  const listCapabilities = useCapabilities(accountId);
  const archiveSourceOf = useCallback(
    (labels: string[]) => archiveFrom(labels, listLabel, listCapabilities),
    [listLabel, listCapabilities],
  );
  // A custom mailbox has no single "active account" to drive per-account label
  // sync (see useAccountSync), so the header's counts need their own refresh loop.
  useSyncAccountLabels(accountIds, isCombined);

  // Header title + "N messages, M unread". Combined counts come from the local
  // store (rules can't be summed from Gmail's per-label counters); account mode
  // still uses Gmail's own label counters.
  // All Mail has no Gmail label (so no counters): count it from the store too.
  const allMailRules =
    !isCombined && labelId === ALL_MAIL_LABEL_ID ? [{ accountId, allOf: [], noneOf: [] }] : [];
  const [combinedCounts] = useCombinedCounts([isCombined ? (combined?.rules ?? []) : allMailRules]);
  const aliasLabels = useLabels(alias && !isCombined ? accountId : null, alias).data;
  const activeLabel = alias
    ? aliasLabels?.find((l) => l.id === labelId)
    : resolveLabel(accountId, labelId);
  const listName = combined
    ? combined.name
    : (folderName(labelId, listCapabilities) ??
      (activeLabel ? labelDisplayName(activeLabel) : null));
  const { mailboxTotal, mailboxUnread } =
    isCombined || allMailRules.length > 0
      ? {
          mailboxTotal: combinedCounts.total,
          mailboxUnread: combinedCounts.unread,
        }
      : { mailboxTotal: activeLabel?.total ?? 0, mailboxUnread: activeLabel?.unread ?? 0 };

  const allMessages: MessageSummary[] = useMemo(() => {
    const pages: { messages: MessageSummary[] }[] = messagesQuery.data?.pages ?? [];
    return onePerConversation(pages.flatMap((p) => p.messages));
  }, [messagesQuery.data]);
  // In Unread mode (without text/chip SQLite filter), clicking a message marks it
  // read (optimistically), which would normally drop it from this filter instantly.
  // Keep the currently selected row pinned in place — Gmail-style — so it only
  // disappears once the selection moves to another message.
  const filteredMessages =
    unreadOnly && !viewFiltering
      ? allMessages.filter((m) => (m.threadUnread ?? m.unread) || m.id === openMessageId)
      : allMessages;
  const dayGroups = groupByDay ? groupMessagesByDay(filteredMessages) : [];
  const visibleMessages = groupByDay
    ? dayGroups.flatMap((group) => (collapsedDays.has(group.day) ? [] : group.messages))
    : filteredMessages;
  const hasNextPage = messagesQuery.hasNextPage;
  const isFetchingNextPage = messagesQuery.isFetchingNextPage;

  const listModifyMessage = useModifyMessage();
  const listModifyThread = useModifyThread();
  const EMPTY_LABELS: ReadonlySet<string> = new Set();
  // The same set for a mailbox each render, so its rows can skip re-rendering.
  const viewLabelIds = useMemo(() => {
    if (globalSearching || !combined) return null;
    const byOwner = new Map<string, Set<string>>();
    for (const rule of combined.rules) {
      const ids = byOwner.get(rule.accountId) ?? new Set<string>();
      for (const id of rule.allOf) ids.add(id);
      byOwner.set(rule.accountId, ids);
    }
    return byOwner;
  }, [globalSearching, combined]);
  const listLabelIds = useMemo(() => new Set([labelId]), [labelId]);
  const viewLabelIdsFor = (ownerId: string): ReadonlySet<string> => {
    if (globalSearching) return EMPTY_LABELS;
    if (viewLabelIds) return viewLabelIds.get(ownerId) ?? EMPTY_LABELS;
    return listLabelIds;
  };
  const fromFor = (ownerId: string) => actedFrom(viewLabelIdsFor(ownerId));

  const listTrashThread = useTrashThread();
  const listDiscardDrafts = useDiscardThreadDrafts();
  const listUntrashThread = useUntrashThread();
  const listTrashMessage = useTrashMessage();
  const listUntrashMessage = useUntrashMessage();

  const keyboardNavRef = useRef(false);
  const selectForNavigation = (row: MessageSummary, focusId?: string) => {
    keyboardNavRef.current = true;
    setCursor({ messageId: row.id, focusId });
    if (openMessageId || openMessagesWithArrows) {
      onSelectMessage(row.id, row.accountId ?? accountId, focusId, { autoFocusDraft: false });
    }
  };

  const selectedRow = filteredMessages.find((m) => m.id === selectedMessageId) ?? null;
  const selectedOwner = selectedRow ? (selectedRow.accountId ?? accountId) : null;
  const selectedCapabilities = useCapabilities(selectedOwner);
  const { multipleLabels } = listCapabilities;

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const threadKey = (m: MessageSummary) => `${m.accountId ?? accountId}:${m.threadId || m.id}`;
  const expandedRows = visibleMessages.filter(
    (m) => (m.threadCount ?? 1) > 1 && expanded.has(threadKey(m)),
  );
  const threadsByKey = useThreads(
    expandedRows.map((m) => ({
      accountId: m.accountId ?? accountId,
      threadId: m.threadId || m.id,
    })),
    alias,
  );
  const threadMessagesOf = (m: MessageSummary): MessageSummary[] =>
    expanded.has(threadKey(m)) ? (threadsByKey.get(threadKey(m)) ?? []).toReversed() : [];
  type NavItem = { row: MessageSummary; focus: MessageSummary | null };
  const navItems: NavItem[] = visibleMessages.flatMap((row) => [
    { row, focus: null },
    ...threadMessagesOf(row).map((m) => ({ row, focus: m })),
  ]);
  const focusedMessage =
    (selectedRow && threadMessagesOf(selectedRow).find((m) => m.id === focusedMessageId)) ?? null;

  const advanceFocusIn = (row: MessageSummary, focus: MessageSummary) => {
    const siblings = threadMessagesOf(row);
    const next = pickAdvanceTarget(
      siblings,
      siblings.findIndex((m) => m.id === focus.id),
    );
    selectForNavigation(row, next?.id);
  };

  const setThreadExpanded = (row: MessageSummary, open: boolean) => {
    const key = threadKey(row);
    console.log("[MessageList:expandThread]", { key, open });
    setExpanded((prev) => {
      if (prev.has(key) === open) return prev;
      const next = new Set(prev);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
    if (!open && row.id === selectedMessageId && focusedMessageId) {
      setCursor({ messageId: row.id });
      if (openMessageId)
        onSelectMessage(row.id, row.accountId ?? accountId, undefined, { autoFocusDraft: false });
    }
  };

  // The single label the list IS (Gmail's v "move" needs a label to leave).
  // Custom mailboxes and search results have none, so v is
  // unavailable there.
  const moveContextLabelId = searching || isCombined ? null : labelId;

  const [labelOverlay, setLabelOverlay] = useState<LabelOverlayMode | null>(null);

  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const anchorRef = useRef<string | null>(null);
  const extentRef = useRef<string | null>(null);
  const clearChecked = () => {
    setChecked((prev) => (prev.size > 0 ? new Set() : prev));
    anchorRef.current = null;
    extentRef.current = null;
  };
  const toggleDay = (group: MessageDay) => {
    const collapsing = !collapsedDays.has(group.day);
    setCollapsedDays((prev) => {
      const next = new Set(prev);
      if (collapsing) next.add(group.day);
      else next.delete(group.day);
      return next;
    });
    if (collapsing) {
      const hiddenIds = new Set(group.messages.map((message) => message.id));
      setChecked((prev) => new Set([...prev].filter((id) => !hiddenIds.has(id))));
      if (cursor && hiddenIds.has(cursor.messageId)) setCursor(null);
      if (anchorRef.current && hiddenIds.has(anchorRef.current)) anchorRef.current = null;
    }
  };
  const clearCheckedForEffect = useLatest(clearChecked);
  /* oxlint-disable react/exhaustive-effect-dependencies, react/set-state-in-effect -- Reset view-local state when the list scope changes. */
  useEffect(() => {
    clearCheckedForEffect.current();
    // Skip state setters when already empty so folder switches don't trigger a redundant second render.
    setExpanded((prev) => (prev.size > 0 ? new Set() : prev));
    setCollapsedDays((prev) => (prev.size > 0 ? new Set() : prev));
    setCursor((prev) => (prev !== null ? null : prev));
  }, [
    accountId,
    labelId,
    combined?.id,
    searching,
    searchQuery,
    debouncedFilterText,
    filterStarred,
    filterAttachments,
    unreadOnly,
    clearCheckedForEffect,
  ]);
  /* oxlint-enable react/exhaustive-effect-dependencies, react/set-state-in-effect */

  const checkedRef = useLatest(checked);
  // Capture phase: Escape clears the multi-selection before home-view's
  // Escape closes the reader.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || checkedRef.current.size === 0 || isTypingTarget(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setChecked(new Set());
      anchorRef.current = null;
      extentRef.current = null;
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [checkedRef]);

  const toggleChecked = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchorRef.current = id;
    extentRef.current = null;
  };

  const selectAll = () => setChecked(new Set(visibleMessages.map((m) => m.id)));

  const rangeSelect = (id: string) => {
    const ids = visibleMessages.map((m) => m.id);
    const from = anchorRef.current ?? selectedMessageId ?? id;
    const a = ids.indexOf(from);
    const b = ids.indexOf(id);
    if (a === -1 || b === -1) {
      toggleChecked(id);
      return;
    }
    const [lo, hi] = a < b ? [a, b] : [b, a];
    setChecked((prev) => {
      const next = new Set(prev);
      for (let i = lo; i <= hi; i++) next.add(ids[i]);
      return next;
    });
    extentRef.current = id;
  };

  const openMessage = (row: MessageSummary, focus?: MessageSummary) => {
    const owner = row.accountId ?? accountId;
    if (focus ? focus.unread : (row.threadUnread ?? row.unread)) {
      if (focus) {
        listModifyMessage.mutate({
          accountId: owner,
          messageId: focus.id,
          removeLabelIds: ["UNREAD"],
        });
      } else {
        listModifyThread.mutate({
          accountId: owner,
          threadId: row.threadId || row.id,
          removeLabelIds: ["UNREAD"],
        });
      }
    }
    setCursor({ messageId: row.id, focusId: focus?.id });
    onSelectMessage(row.id, owner, focus?.id);
  };

  const handleRowClick = (e: React.MouseEvent, message: MessageSummary) => {
    if (isModClick(e) && !e.altKey && !e.shiftKey) {
      onSelectMessage(message.id, message.accountId ?? accountId);
      return;
    }
    // Option/Alt-click adds/removes one row, Finder-style. The open message
    // counts as already selected, so the first such click keeps it instead of
    // starting over.
    if (e.altKey && !e.shiftKey) {
      if (
        checkedRef.current.size === 0 &&
        selectedMessageId &&
        selectedMessageId !== message.id &&
        visibleMessages.some((m) => m.id === selectedMessageId)
      ) {
        setChecked(new Set([selectedMessageId]));
      }
      toggleChecked(message.id);
      return;
    }
    if (e.shiftKey) {
      rangeSelect(message.id);
      return;
    }
    if (checkedRef.current.size > 0) {
      toggleChecked(message.id);
      return;
    }
    clearChecked();
    anchorRef.current = message.id;
    console.log("[MessageList:selectMessage]", { messageId: message.id });
    openMessage(message);
  };

  const checkedRows = visibleMessages.filter((m) => checked.has(m.id));

  // Surface the multi-selection to the chat panel. Keyed on the id signature
  // so it only fires when the set actually changes (checkedRows is a fresh
  // array every render).
  const selectionSig = checkedRows.map((m) => `${m.accountId ?? accountId}:${m.id}`).join(",");
  const selectionRef = useLatest(onSelectionChange);
  const checkedRowsRef = useLatest(checkedRows);
  useEffect(() => {
    selectionRef.current?.(checkedRowsRef.current);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [selectionSig, checkedRowsRef, selectionRef]);
  const bulk = (
    label: string,
    run: (m: MessageSummary) => void,
    { undoable }: { undoable?: boolean } = {},
  ) => {
    console.log("[MessageList:bulk]", { action: label, count: checkedRows.length });
    if (undoable ?? true) beginUndoGroup(checkedRows.length);
    for (const m of checkedRows) run(m);
    clearChecked();
  };
  const bulkArchive = () =>
    bulk(
      "archive",
      (m) =>
        void listModifyThread.mutateAsync({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
          removeLabelIds: [archiveSourceOf(rowLabels(m)) ?? "INBOX"],
          from: fromFor(m.accountId ?? accountId),
        }),
    );
  const inDrafts = (owner: string) => viewLabelIdsFor(owner).has("DRAFT");
  // In Drafts, Delete discards the conversation's drafts, not the conversation.
  const trashRow = (owner: string, threadId: string) =>
    void (inDrafts(owner)
      ? listDiscardDrafts.mutateAsync({ accountId: owner, threadId })
      : listTrashThread.mutateAsync({ accountId: owner, threadId, from: fromFor(owner) }));
  const bulkDiscards = checkedRows.some((m) => inDrafts(m.accountId ?? accountId));
  const bulkTrash = () =>
    bulk("trash", (m) => trashRow(m.accountId ?? accountId, m.threadId || m.id), {
      undoable: !bulkDiscards,
    });
  const bulkJunk = () =>
    bulk(
      "junk",
      (m) =>
        void listModifyThread.mutateAsync({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
          addLabelIds: ["SPAM"],
          removeLabelIds: ["INBOX"],
          from: fromFor(m.accountId ?? accountId),
        }),
    );
  const bulkMarkRead = () =>
    bulk(
      "read",
      (m) =>
        void listModifyThread.mutateAsync({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
          removeLabelIds: ["UNREAD"],
        }),
      { undoable: false }, // mark-read never registers an undo
    );
  const bulkUntrash = () =>
    bulk(
      "untrash",
      (m) =>
        void listUntrashThread.mutateAsync({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
        }),
      { undoable: false },
    );
  const listDeleteForever = useDeleteThreadsForever();
  const [confirmDeleteRows, setConfirmDeleteRows] = useState<MessageSummary[] | null>(null);
  const handleDeleteForeverConfirm = () => {
    const rows = confirmDeleteRows ?? [];
    setConfirmDeleteRows(null);
    console.log("[MessageList:deleteForever]", { count: rows.length });
    const byAccount = new Map<string, string[]>();
    for (const m of rows) {
      const owner = m.accountId ?? accountId;
      const threadIds = byAccount.get(owner) ?? [];
      threadIds.push(m.threadId || m.id);
      byAccount.set(owner, threadIds);
    }
    for (const [owner, threadIds] of byAccount) {
      void listDeleteForever.mutateAsync({ accountId: owner, threadIds });
    }
    // Nothing to undo into: an older undo would now target deleted mail.
    clearUndo();
    clearChecked();
  };
  const bulkNotJunk = () =>
    bulk(
      "notJunk",
      (m) =>
        void listModifyThread.mutateAsync({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
          addLabelIds: ["INBOX"],
          removeLabelIds: ["SPAM"],
          from: fromFor(m.accountId ?? accountId),
        }),
    );
  // Trash/spam rows only surface in their own views, so a uniform selection
  // decides the bar's vocabulary; mixed selections fall back to the default.
  const allTrashed =
    checkedRows.length > 0 && checkedRows.every((m) => rowLabels(m).includes("TRASH"));
  const allJunk =
    !allTrashed &&
    checkedRows.length > 0 &&
    checkedRows.every((m) => isJunk(rowLabels(m), labelId === "SPAM"));

  const trashCheckedRef = useLatest(allTrashed ? bulkUntrash : bulkTrash);

  const bulkMarkUnread = () => {
    if (selectedMessageId && checked.has(selectedMessageId)) onDeselect();
    bulk(
      "unread",
      (m) =>
        void listModifyMessage.mutateAsync({
          accountId: m.accountId ?? accountId,
          messageId: m.id,
          addLabelIds: ["UNREAD"],
        }),
    );
  };

  const selectionMenu = (
    <>
      <ContextMenuLabel>{checked.size} selected</ContextMenuLabel>
      {checked.size < visibleMessages.length ? (
        <ContextMenuItem onClick={selectAll}>Select all</ContextMenuItem>
      ) : null}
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
          <ContextMenuItem onClick={bulkArchive}>Archive</ContextMenuItem>
          <ContextMenuItem onClick={bulkJunk}>Move to junk</ContextMenuItem>
          <ContextMenuItem variant="destructive" onClick={bulkTrash}>
            {bulkDiscards ? "Discard drafts" : "Move to trash"}
          </ContextMenuItem>
        </>
      )}
      {allTrashed || allJunk ? (
        <ContextMenuItem variant="destructive" onClick={() => setConfirmDeleteRows(checkedRows)}>
          Delete forever…
        </ContextMenuItem>
      ) : null}
    </>
  );

  const advanceFrom = (rowId: string) => {
    const idx = visibleMessages.findIndex((m) => m.id === rowId);
    const next = pickAdvanceTarget(visibleMessages, idx);
    if (next) selectForNavigation(next);
    else onDeselect();
  };
  useLayoutEffect(() => {
    advanceRef.current = (fromMessageId: string) => {
      if (focusedMessage && selectedRow && fromMessageId === selectedRow.id) {
        advanceFocusIn(selectedRow, focusedMessage);
        return true;
      }
      const idx = visibleMessages.findIndex((m) => m.id === fromMessageId);
      if (idx === -1) return false;
      const next = pickAdvanceTarget(visibleMessages, idx);
      if (!next) return false;
      selectForNavigation(next);
      return true;
    };
  });

  const handleOverlayPick = (pickedId: string, wasApplied: boolean) => {
    const row = selectedRow;
    if (!row || !labelOverlay) return;
    const owner = row.accountId ?? accountId;
    const rowThreadId = row.threadId || row.id;
    if (labelOverlay === "label" && !selectedCapabilities.multipleLabels) {
      if (wasApplied) return;
      const labels = allLabels.find((l) => l.accountId === owner)?.labels ?? [];
      const move = moveToFolder(rowLabels(row), pickedId, labels);
      console.log("[MessageList:moveToFolder]", { rowThreadId, pickedId });
      if (moveContextLabelId && move.removeLabelIds.includes(moveContextLabelId)) {
        advanceFrom(row.id);
      }
      void listModifyThread.mutateAsync({
        accountId: owner,
        threadId: rowThreadId,
        ...move,
        from: fromFor(owner),
      });
      return;
    }
    if (labelOverlay === "label") {
      console.log("[MessageList:labelAs]", { rowThreadId, pickedId, wasApplied });
      void listModifyThread.mutateAsync({
        accountId: owner,
        threadId: rowThreadId,
        addLabelIds: wasApplied ? undefined : [pickedId],
        removeLabelIds: wasApplied ? [pickedId] : undefined,
      });
      return;
    }
    const removable =
      moveContextLabelId &&
      isMoveSourceLabel(moveContextLabelId, pickedId, selectedCapabilities.foldersAndCategories);
    console.log("[MessageList:moveTo]", { rowThreadId, pickedId, from: moveContextLabelId });
    if (removable) advanceFrom(row.id);
    void listModifyThread.mutateAsync({
      accountId: owner,
      threadId: rowThreadId,
      addLabelIds: pickedId === moveContextLabelId ? undefined : [pickedId],
      removeLabelIds: removable ? [moveContextLabelId] : undefined,
      from: fromFor(owner),
    });
  };

  const allLabels = useAllAccountLabels(accountIds);

  const shortcutState = useRef({
    visibleMessages,
    selectedRow,
    selectedMessageId,
    accountId,
    moveContextLabelId,
    navItems,
    focusedMessage,
    allLabels,
  });
  useLayoutEffect(() => {
    shortcutState.current = {
      visibleMessages,
      selectedRow,
      selectedMessageId,
      accountId,
      moveContextLabelId,
      navItems,
      focusedMessage,
      allLabels,
    };
  });
  const rowCommand =
    (
      fn: (ctx: {
        rows: MessageSummary[];
        idx: number;
        row: MessageSummary | undefined;
        owner: string;
        threadId: string;
        select: (m: MessageSummary) => void;
        advance: () => void;
        focus: MessageSummary | null;
        advanceFocus: () => void;
        checked: ReadonlySet<string>;
        moveContextLabelId: string | null | undefined;
      }) => boolean | void,
    ) =>
    (e: KeyboardEvent) => {
      if (e.repeat && performance.now() - e.timeStamp > 80) return;
      const {
        visibleMessages: rows,
        selectedRow: openRow,
        selectedMessageId: selId,
        accountId: fallbackAccount,
        focusedMessage: focus,
      } = shortcutState.current;
      if (rows.length === 0 && !openRow) return false;
      const idx = rows.findIndex((m) => m.id === selId);
      const row = idx >= 0 ? rows[idx] : (openRow ?? undefined);
      const select = (m: MessageSummary) => selectForNavigation(m);
      return fn({
        rows,
        idx,
        row,
        owner: row ? (row.accountId ?? fallbackAccount) : "",
        threadId: row ? row.threadId || row.id : "",
        select,
        advance: () => {
          const next = pickAdvanceTarget(rows, idx);
          if (next) select(next);
          else onDeselect();
        },
        focus,
        advanceFocus: () => {
          if (row && focus) advanceFocusIn(row, focus);
        },
        checked: checkedRef.current,
        moveContextLabelId: shortcutState.current.moveContextLabelId,
      });
    };
  const navCommand = (step: 1 | -1) => (e: KeyboardEvent) => {
    if (e.repeat && performance.now() - e.timeStamp > 80) return;
    const {
      navItems: nav,
      selectedMessageId: selId,
      focusedMessage: focus,
    } = shortcutState.current;
    if (nav.length === 0) return false;
    const extent = extentRef.current;
    let idx = extent ? nav.findIndex((n) => n.row.id === extent && !n.focus) : -1;
    if (idx === -1)
      idx = nav.findIndex(
        (n) => n.row.id === selId && (n.focus?.id ?? null) === (focus?.id ?? null),
      );
    if (checkedRef.current.size > 0) clearChecked();
    // Handled even at the ends of the list — arrows must never scroll it.
    const target = idx === -1 ? nav[0] : nav[idx + step];
    if (!target) return;
    selectForNavigation(target.row, target.focus?.id);
  };
  /** Shift+↑/↓: selects from the anchor to a row past the extent, so heading
      back toward the anchor shrinks the selection (Finder-style). */
  const extendCommand = (step: 1 | -1) => (e: KeyboardEvent) => {
    if (e.repeat && performance.now() - e.timeStamp > 80) return;
    if (scrollRef.current?.closest("[inert]")) return false;
    const { visibleMessages: rows, selectedMessageId: selId } = shortcutState.current;
    const ids = rows.map((m) => m.id);
    const anchor = ids.indexOf(
      (checkedRef.current.size > 0 ? anchorRef.current : null) ?? selId ?? "",
    );
    if (anchor === -1) return navCommand(step)(e);
    const extent = extentRef.current ? ids.indexOf(extentRef.current) : -1;
    const to = (extent === -1 ? anchor : extent) + step;
    if (to < 0 || to >= ids.length) return;
    anchorRef.current = ids[anchor];
    extentRef.current = ids[to];
    setChecked(new Set(ids.slice(Math.min(anchor, to), Math.max(anchor, to) + 1)));
    scrollRef.current
      ?.querySelector(`[data-message-id="${CSS.escape(ids[to])}"]`)
      ?.scrollIntoView({ block: "nearest", behavior: "instant" });
  };
  const openViewFilter = () => {
    setFilterOpen(true);
    setTimeout(() => {
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
    }, 0);
  };
  const closeViewFilter = () => {
    setFilterOpen(false);
    setFilterText("");
    setFilterStarred(false);
    setFilterAttachments(false);
  };
  const clearViewFilterValues = () => {
    setFilterText("");
    setFilterStarred(false);
    setFilterAttachments(false);
    setMailboxMode("all");
  };
  const focusFirstVisible = () => {
    const first = visibleMessages[0];
    if (first) selectForNavigation(first);
  };

  useCommandHandlers({
    "list.filter": () => {
      if (globalSearching) return false;
      openViewFilter();
    },
    "list.next": navCommand(1),
    "list.previous": navCommand(-1),
    "list.extendSelectionDown": extendCommand(1),
    "list.extendSelectionUp": extendCommand(-1),
    "list.open": rowCommand(({ row, focus }) => {
      if (!row) return false;
      openMessage(row, focus ?? undefined);
    }),
    "list.expandThread": rowCommand(({ row }) => {
      if (!row || (row.threadCount ?? 1) <= 1) return false;
      setThreadExpanded(row, true);
    }),
    "list.collapseThread": rowCommand(({ row }) => {
      if (!row || !expanded.has(threadKey(row))) return false;
      setThreadExpanded(row, false);
    }),
    // With rows multi-selected, triage keys act on the whole selection; with
    // one message of a conversation open, on that message alone.
    "message.archive": (e: KeyboardEvent) =>
      rowCommand(({ row, owner, threadId, advance, focus, advanceFocus, checked }) => {
        if (checked.size > 0) return bulkArchive();
        if (!row) return false;
        if (focus) {
          const from = archiveSourceOf(focus.labelIds);
          if (from) advanceFocus();
          void listModifyMessage.mutateAsync({
            accountId: owner,
            messageId: focus.id,
            addLabelIds: from ? undefined : ["INBOX"],
            removeLabelIds: from ? [from] : undefined,
          });
          return;
        }
        const from = archiveSourceOf(rowLabels(row));
        if (from) advance();
        void listModifyThread.mutateAsync({
          accountId: owner,
          threadId,
          addLabelIds: from ? undefined : ["INBOX"],
          removeLabelIds: from ? [from] : undefined,
          from: fromFor(owner),
        });
      })(e),
    "message.trash": (e: KeyboardEvent) =>
      rowCommand(({ row, owner, threadId, advance, focus, advanceFocus, checked }) => {
        if (checked.size > 0) {
          trashCheckedRef.current();
          return;
        }
        if (!row) return false;
        if (focus) {
          if (focus.labelIds.includes("TRASH")) {
            void listUntrashMessage.mutateAsync({ accountId: owner, messageId: focus.id });
          } else {
            advanceFocus();
            void listTrashMessage.mutateAsync({ accountId: owner, messageId: focus.id });
          }
          return;
        }
        if (rowLabels(row).includes("TRASH")) {
          void listUntrashThread.mutateAsync({ accountId: owner, threadId });
        } else {
          advance();
          trashRow(owner, threadId);
        }
      })(e),
    "message.junk": (e: KeyboardEvent) =>
      rowCommand(({ row, owner, threadId, advance, focus, advanceFocus, checked }) => {
        if (checked.size > 0) return allJunk ? bulkNotJunk() : bulkJunk();
        if (!row) return false;
        if (focus) {
          const focusJunk = isJunk(focus.labelIds, labelId === "SPAM");
          advanceFocus();
          void listModifyMessage.mutateAsync({
            accountId: owner,
            messageId: focus.id,
            addLabelIds: focusJunk ? ["INBOX"] : ["SPAM"],
            removeLabelIds: focusJunk ? ["SPAM"] : ["INBOX"],
          });
          return;
        }
        const rowJunk = isJunk(rowLabels(row), labelId === "SPAM");
        advance();
        void listModifyThread.mutateAsync({
          accountId: owner,
          threadId,
          addLabelIds: rowJunk ? ["INBOX"] : ["SPAM"],
          removeLabelIds: rowJunk ? ["SPAM"] : ["INBOX"],
          from: fromFor(owner),
        });
      })(e),
    "message.star": rowCommand(({ row, owner, threadId, focus }) => {
      if (!row) return false;
      if (!focus && (row.threadStarred ?? row.starred)) {
        void listModifyThread.mutateAsync({
          accountId: owner,
          threadId,
          removeLabelIds: ["STARRED"],
        });
        return;
      }
      const target = focus ?? row;
      void listModifyMessage.mutateAsync({
        accountId: owner,
        messageId: target.id,
        addLabelIds: target.starred ? undefined : ["STARRED"],
        removeLabelIds: target.starred ? ["STARRED"] : undefined,
      });
    }),
    "message.markUnread": (e: KeyboardEvent) =>
      rowCommand(({ row, owner, focus, checked }) => {
        if (checked.size > 0) return bulkMarkUnread();
        if (!row) return false;
        void listModifyMessage.mutateAsync({
          accountId: owner,
          messageId: (focus ?? row).id,
          addLabelIds: ["UNREAD"],
        });
        onDeselect();
      })(e),
    "message.markRead": (e: KeyboardEvent) =>
      rowCommand(({ row, owner, threadId, focus, checked }) => {
        if (checked.size > 0) return bulkMarkRead();
        if (!row) return false;
        if (focus) {
          void listModifyMessage.mutateAsync({
            accountId: owner,
            messageId: focus.id,
            removeLabelIds: ["UNREAD"],
          });
          return;
        }
        void listModifyThread.mutateAsync({
          accountId: owner,
          threadId,
          removeLabelIds: ["UNREAD"],
        });
      })(e),
    "message.label": rowCommand(({ row }) => {
      if (!row) return false;
      setLabelOverlay("label");
    }),
    "message.move": rowCommand(({ row, moveContextLabelId }) => {
      if (!row || !moveContextLabelId) return false;
      setLabelOverlay("move");
    }),
    // A label's own shortcut (label.move:<name>): moves the selection there,
    // folder-style: the label is added, and the mailbox's label plus every
    // other label on the conversation come off. Resolved by name so one
    // binding works in every account.
    "label.move": (_e, labelName) => {
      const {
        visibleMessages: rows,
        selectedMessageId: selId,
        accountId: fallbackAccount,
        moveContextLabelId: viewLabelId,
        allLabels: labelsByAccount,
      } = shortcutState.current;
      if (!labelName) return false;
      const multi = checkedRef.current.size > 0;
      const targets = multi
        ? rows.filter((m) => checkedRef.current.has(m.id))
        : rows.filter((m) => m.id === selId);
      if (targets.length === 0) return false;
      const moves = targets.flatMap((m) => {
        const owner = m.accountId ?? fallbackAccount;
        const userLabels = labelsByAccount
          .find((a) => a.accountId === owner)
          ?.labels.filter((l) => l.type === "user");
        const target = userLabels?.find((l) => l.name === labelName);
        if (!userLabels || !target) return [];
        const outlook = target.id.startsWith("folder:") || target.id.startsWith("category:");
        const userIds = new Set(
          userLabels
            .filter((l) => !outlook || isMoveSourceLabel(l.id, target.id, true))
            .map((l) => l.id),
        );
        const remove = rowLabels(m).filter((id) => userIds.has(id) && id !== target.id);
        const leavesView =
          viewLabelId != null && isMoveSourceLabel(viewLabelId, target.id, outlook);
        if (leavesView && !remove.includes(viewLabelId)) remove.push(viewLabelId);
        return [{ m, owner, targetId: target.id, remove, leavesView }];
      });
      if (moves.length === 0) {
        toast.error(`No label named “${labelName}” in this account`);
        return;
      }
      console.log("[MessageList:labelShortcut]", { labelName, count: moves.length });
      if (!multi && moves[0].leavesView) {
        const idx = rows.findIndex((m) => m.id === moves[0].m.id);
        const next = pickAdvanceTarget(rows, idx);
        if (next) selectForNavigation(next);
        else onDeselect();
      }
      if (multi) beginUndoGroup(moves.length);
      for (const { m, owner, targetId, remove } of moves) {
        void listModifyThread.mutateAsync({
          accountId: owner,
          threadId: m.threadId || m.id,
          addLabelIds: [targetId],
          removeLabelIds: remove.length > 0 ? remove : undefined,
          from: fromFor(owner),
        });
      }
      if (multi) clearChecked();
    },
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const listInnerRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef(0);
  const viewportHeightRef = useRef(900);
  const [rowHeights, setRowHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [heightsForCompact, setHeightsForCompact] = useState(fullWidthRows);
  if (heightsForCompact !== fullWidthRows) {
    setHeightsForCompact(fullWidthRows);
    if (rowHeights.size > 0) setRowHeights(new Map());
  }

  // Flatten day headers + message rows so both grouped and ungrouped views virtualize uniformly.
  type VirtualEntry =
    | { kind: "day"; key: string; group: MessageDay; collapsed: boolean }
    | { kind: "message"; key: string; message: MessageSummary };
  const virtualItems = useMemo<VirtualEntry[]>(() => {
    if (!groupByDay) {
      return visibleMessages.map((message) => ({
        kind: "message" as const,
        key: `${message.accountId ?? accountId}:${message.id}`,
        message,
      }));
    }
    const out: VirtualEntry[] = [];
    for (const group of dayGroups) {
      const collapsed = collapsedDays.has(group.day);
      out.push({ kind: "day", key: `day:${group.day}`, group, collapsed });
      if (!collapsed) {
        for (const message of group.messages) {
          out.push({
            kind: "message",
            key: `${message.accountId ?? accountId}:${message.id}`,
            message,
          });
        }
      }
    }
    return out;
  }, [groupByDay, dayGroups, collapsedDays, visibleMessages, accountId]);

  const defaultRowHeight = fullWidthRows ? 44 : 84;
  const virtualLayout = useMemo(() => {
    const n = virtualItems.length;
    const offsets = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const item = virtualItems[i]!;
      const measured = rowHeights.get(item.key);
      const est =
        measured ??
        (item.kind === "day"
          ? 40
          : defaultRowHeight +
            (expanded.has(
              `${item.message.accountId ?? accountId}:${item.message.threadId || item.message.id}`,
            )
              ? 140
              : 0));
      offsets[i + 1] = offsets[i]! + est;
    }
    return { offsets, total: offsets[n] ?? 0 };
  }, [virtualItems, defaultRowHeight, expanded, accountId, rowHeights]);

  const OVERSCAN_PX = 750;
  const computeRange = useCallback(
    (top: number, height: number, n: number, offsets: Float64Array) => {
      if (n === 0) return { startIdx: 0, endIdx: 0 };
      if (n <= 40) return { startIdx: 0, endIdx: n };
      const minY = Math.max(0, top - OVERSCAN_PX);
      const maxY = top + height + OVERSCAN_PX;
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid + 1]! < minY) lo = mid + 1;
        else hi = mid;
      }
      const start = lo;
      lo = start;
      hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (offsets[mid]! < maxY) lo = mid + 1;
        else hi = mid;
      }
      return { startIdx: start, endIdx: Math.min(n, Math.max(lo, start + 30)) };
    },
    [],
  );

  const layoutRef = useLatest({ n: virtualItems.length, offsets: virtualLayout.offsets });
  const [visibleRange, setVisibleRange] = useState(() =>
    computeRange(0, 900, virtualItems.length, virtualLayout.offsets),
  );

  const syncVisibleRange = useCallback(() => {
    const { n, offsets } = layoutRef.current;
    const next = computeRange(scrollTopRef.current, viewportHeightRef.current, n, offsets);
    setVisibleRange((prev) =>
      prev.startIdx === next.startIdx && prev.endIdx === next.endIdx ? prev : next,
    );
  }, [computeRange, layoutRef]);

  /* oxlint-disable react/exhaustive-effect-dependencies -- Re-sync virtual slice when list geometry or scope resets. */
  useLayoutEffect(() => {
    syncVisibleRange();
  }, [virtualItems.length, virtualLayout, syncVisibleRange]);

  useEffect(() => {
    scrollTopRef.current = 0;
    const el = scrollRef.current;
    if (el && el.scrollTop !== 0) el.scrollTop = 0;
    syncVisibleRange();
  }, [
    accountId,
    labelId,
    combined?.id,
    searching,
    searchQuery,
    debouncedFilterText,
    filterStarred,
    filterAttachments,
    unreadOnly,
    syncVisibleRange,
  ]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncSize = () => {
      const h = el.clientHeight;
      if (h > 0 && h !== viewportHeightRef.current) {
        viewportHeightRef.current = h;
        syncVisibleRange();
      }
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncVisibleRange]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  const startIdx = Math.min(visibleRange.startIdx, virtualItems.length);
  const endIdx = Math.min(visibleRange.endIdx, virtualItems.length);
  const paddingTop = virtualLayout.offsets[startIdx] ?? 0;
  const paddingBottom = Math.max(0, virtualLayout.total - (virtualLayout.offsets[endIdx] ?? 0));

  const onListScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    scrollTopRef.current = el.scrollTop;
    syncVisibleRange();
  }, [syncVisibleRange]);

  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    if (virtualItems.length > 0 && endIdx >= virtualItems.length - 12) {
      console.log("[MessageList:autoLoadMore]");
      void messagesQuery.fetchNextPage({ cancelRefetch: false });
    }
  }, [endIdx, virtualItems.length, hasNextPage, isFetchingNextPage, messagesQuery]);

  // Keep keyboard-selected row scrolled into view without forcing layout on mouse clicks.
  /* oxlint-disable react/exhaustive-effect-dependencies -- scrollRef is a stable ref object. */
  useEffect(() => {
    if (!selectedMessageId || !keyboardNavRef.current) return;
    keyboardNavRef.current = false;
    const idx = virtualItems.findIndex(
      (item) => item.kind === "message" && item.message.id === selectedMessageId,
    );
    if (idx < 0) return;
    const top = virtualLayout.offsets[idx]!;
    const bottom = virtualLayout.offsets[idx + 1]!;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el || el.closest("[inert]")) return;
      if (top < el.scrollTop) {
        el.scrollTop = top;
      } else if (bottom > el.scrollTop + el.clientHeight) {
        el.scrollTop = Math.max(0, bottom - el.clientHeight);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedMessageId, virtualItems, virtualLayout]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  // Warm React Query from local SQLite for visible top rows in a single zero-network IPC
  // so clicking any visible email hits memory immediately without spending provider quota.
  const prefetchSig = visibleMessages
    .slice(0, 15)
    .map((m) => m.id)
    .join(",");
  const visibleMessagesRef = useLatest(visibleMessages);
  /* oxlint-disable react/exhaustive-effect-dependencies -- Re-run batch local prefetch only when visible top ids change. */
  useEffect(() => {
    const top = visibleMessagesRef.current.slice(0, 15);
    if (top.length === 0) return;
    const missing = top.filter(
      (m) => qc.getQueryData(queryKeys.message(m.accountId ?? accountId, m.id)) === undefined,
    );
    if (missing.length === 0) return;
    let cancelled = false;
    void mailApi
      .getCachedMessages({
        items: missing.map((m) => ({
          accountId: m.accountId ?? accountId,
          messageId: m.id,
          threadId: m.threadId || m.id,
        })),
        alias,
      })
      .then((res) => {
        if (cancelled) return;
        for (const entry of res.messages) {
          qc.setQueryData(queryKeys.message(entry.accountId, entry.messageId), entry.detail);
        }
        for (const entry of res.threads) {
          qc.setQueryData(queryKeys.thread(entry.accountId, entry.threadId, alias), entry.messages);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [prefetchSig, accountId, alias, qc, visibleMessagesRef]);

  // Measure unmeasured visible rows asynchronously in a single rAF batch so scrolling never thrashes layout.
  useEffect(() => {
    const container = listInnerRef.current;
    if (!container || virtualItems.length <= 40) return;
    const raf = requestAnimationFrame(() => {
      const additions: [string, number][] = [];
      let changed = false;
      for (const child of container.children) {
        const key = (child as HTMLElement).dataset.virtualKey;
        if (!key || rowHeights.has(key)) continue;
        const h = (child as HTMLElement).offsetHeight;
        if (h > 0) {
          additions.push([key, h]);
          const est = key.startsWith("day:") ? 40 : defaultRowHeight;
          if (Math.abs(h - est) > 4) changed = true;
        }
      }
      if (changed && additions.length > 0) {
        setRowHeights((prev) => {
          const next = new Map(prev);
          for (const [k, h] of additions) next.set(k, h);
          return next;
        });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [startIdx, endIdx, virtualItems.length, defaultRowHeight, rowHeights]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  const localResultCount = useMemo(() => {
    if (!globalSearching || !liveSearchQuery) return 0;
    const pages = localSearch.data?.pages ?? [];
    return onePerConversation(pages.flatMap((p) => p.messages)).length;
  }, [globalSearching, liveSearchQuery, localSearch.data]);

  const isLoading = globalSearching
    ? Boolean(liveSearchQuery) &&
      filteredMessages.length === 0 &&
      (localSearch.isLoading || remotePending)
    : messagesQuery.isLoading;

  // Outside the Inbox (labels, other folders, global search), rows still in the inbox say so.
  const inInboxContext = !globalSearching && labelId === "INBOX";

  const firstSearchPage = remoteReady ? remoteSearch.data?.pages[0] : undefined;
  const searchFailed = [
    ...new Set(remoteReady ? (remoteSearch.data?.pages.flatMap((p) => p.failed ?? []) ?? []) : []),
  ];
  const addressesByAccount = useMemo(
    () => new Map(accounts.map((a) => [a.id, addressesOf(a)])),
    [accounts],
  );
  const ownAddressesOf = (owner: string) => addressesByAccount.get(owner) ?? [owner];
  // Row callbacks that keep their identity, so a row re-renders only when its own data does.
  const rowHandlers = useHandlers({
    toggleChecked,
    toggleExpanded: (m: MessageSummary) => setThreadExpanded(m, !expanded.has(threadKey(m))),
    dragStart: (e: React.DragEvent, m: MessageSummary) => handleRowDragStart(e, m),
    rowClick: (e: React.MouseEvent, m: MessageSummary) => handleRowClick(e, m),
    open: (m: MessageSummary) => onSelectMessage(m.id, m.accountId ?? accountId),
    prefetch: (m: MessageSummary) => {
      const owner = m.accountId ?? accountId;
      void prefetchMessage(qc, owner, m.id);
      void qc.prefetchQuery(threadQuery(owner, m.threadId || m.id, alias));
    },
    deleteForever: (m: MessageSummary) => setConfirmDeleteRows([m]),
    deselect: () => onDeselect(),
    advance: (m: MessageSummary) => {
      if (m.id === openMessageId) advanceFrom(m.id);
    },
    chatAgent: (m: MessageSummary) => {
      openMessage(m);
      onOpenChat?.();
    },
    selectAll,
  });
  const handleRowDragStart = (e: React.DragEvent, message: MessageSummary) => {
    const rows = checked.has(message.id) ? checkedRows : [message];
    console.log("[MessageList:dragStart]", { count: rows.length });
    writeThreadDrag(e.dataTransfer, {
      threads: rows.map((m) => ({
        accountId: m.accountId ?? accountId,
        threadId: m.threadId || m.id,
      })),
      fromLabelId: moveContextLabelId,
    });
    setThreadDragImage(
      e.dataTransfer,
      rows.length > 1
        ? { title: `${rows.length} conversations` }
        : {
            title: senderLabel(message.fromName, message.fromEmail, message.accountId ?? accountId),
            subtitle: message.subject || "(no subject)",
          },
    );
  };

  const renderMessage = (message: MessageSummary) => {
    const key = `${message.accountId ?? accountId}:${message.id}`;
    return (
      <div className="message-list-group" key={key} data-virtual-key={key}>
        <ListRow
          viewLabelIds={viewLabelIdsFor(message.accountId ?? accountId)}
          message={message}
          selected={selectedMessageId === message.id && !focusedMessageId}
          checked={checked.has(message.id)}
          selecting={checked.size > 0}
          selectionMenu={checked.has(message.id) ? selectionMenu : undefined}
          expanded={expanded.has(threadKey(message))}
          accountId={accountId}
          ownAddresses={ownAddressesOf(message.accountId ?? accountId)}
          resolveLabel={resolveLabel}
          combined={combined}
          accounts={accounts}
          showInboxChip={!inInboxContext}
          archiveFrom={archiveSourceOf}
          unreadStyle={unreadStyle}
          handlers={rowHandlers}
        />
        {threadMessagesOf(message).length > 0 ? (
          <div className="message-list-thread-messages flex flex-col px-2 pb-1">
            {threadMessagesOf(message).map((m) => (
              <ThreadMessageRow
                key={m.id}
                message={m}
                selected={selectedMessageId === message.id && focusedMessageId === m.id}
                onClick={() => {
                  clearChecked();
                  console.log("[MessageList:selectThreadMessage]", { messageId: m.id });
                  openMessage(message, m);
                }}
              />
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div data-mail-list-pane="" className="relative flex h-full min-w-0 flex-col">
      {search ? (
        <SearchHeader
          query={search.query}
          onQueryChange={search.onQueryChange}
          onCommit={(q) => {
            setCommittedQuery(q);
            search.onCommit(q);
          }}
          onExit={search.onExit}
          onArrowDown={focusFirstVisible}
          accounts={accounts}
          scope={search.accountIds}
          onScope={search.onScope}
          estimate={firstSearchPage ? firstSearchPage.estimate : null}
          localCount={localResultCount}
          remotePending={remotePending}
          offline={Boolean(firstSearchPage?.offline)}
          failed={searchFailed}
          focusRef={search.focusRef}
          messageOpen={search.messageOpen}
          headerLeading={headerLeading}
          headerTrailing={headerTrailing}
        />
      ) : null}
      {/* Header */}
      <div
        className={cn(
          "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-4",
          search && "hidden",
        )}
      >
        {headerLeading}
        <div className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
          {/* Where you are (the sidebar may be hidden), then how much. */}
          {listName ? (
            <>
              <span className="font-medium text-foreground font-reading">{listName}</span>
              {" · "}
            </>
          ) : null}
          {formatMailboxSummary(mailboxTotal, mailboxUnread)}
        </div>
        <HintTooltip
          label={filterOpen ? "Hide filter" : `Filter ${listName || "this list"}`}
          hint={<ShortcutText command="list.filter" />}
        >
          <IconButton
            label={filterOpen ? "Hide filter" : `Filter ${listName || "this list"}`}
            aria-pressed={filterOpen || viewFiltering}
            onClick={() => (filterOpen ? closeViewFilter() : openViewFilter())}
          >
            <ListFilterIcon
              className={cn("size-4", (filterOpen || viewFiltering) && "text-primary")}
            />
          </IconButton>
        </HintTooltip>
        <HintTooltip label={unreadOnly ? "Show all messages" : "Show unread only"}>
          <IconButton
            label={unreadOnly ? "Show all messages" : "Show unread only"}
            aria-pressed={unreadOnly}
            onClick={() => setMailboxMode(unreadOnly ? "all" : "unread")}
          >
            <UnreadFilterIcon
              on={unreadOnly}
              className={cn("size-4", unreadOnly && "text-primary")}
            />
          </IconButton>
        </HintTooltip>
        {headerTrailing}
      </div>

      {/* Slim in-place view filter bar — 100% local, never leaves the current view. */}
      {!search && filterOpen ? (
        <div className="flex shrink-0 flex-col gap-2 border-b border-border/50 px-3 pb-2.5 pt-1">
          <div className="flex h-8 items-center gap-2 rounded-pill bg-accent-surface px-3 transition-colors focus-within:bg-secondary">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={filterInputRef}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              autoComplete="off"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  filterInputRef.current?.blur();
                  focusFirstVisible();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if ((e.metaKey || e.ctrlKey) && trimmedFilterText) {
                    onGlobalSearch?.(trimmedFilterText);
                  } else if (trimmedFilterText && filteredMessages.length === 0 && !isLoading) {
                    onGlobalSearch?.(trimmedFilterText);
                  } else {
                    filterInputRef.current?.blur();
                    focusFirstVisible();
                  }
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (filterText || filterStarred || filterAttachments) {
                    setFilterText("");
                    setFilterStarred(false);
                    setFilterAttachments(false);
                  } else {
                    closeViewFilter();
                  }
                }
              }}
              placeholder={`Filter ${listName || "this list"}…`}
              aria-label={`Filter ${listName || "this list"}`}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
            />
            {filterText ? (
              <button
                type="button"
                aria-label="Clear filter text"
                onClick={() => {
                  setFilterText("");
                  filterInputRef.current?.focus();
                }}
                className="shrink-0 text-faint-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Close filter"
                onClick={closeViewFilter}
                className="shrink-0 text-faint-foreground hover:text-foreground"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMailboxMode(unreadOnly ? "all" : "unread")}
              className={cn(
                chipVariants({ size: "sm", variant: unreadOnly ? "active" : "outline" }),
                "cursor-pointer",
                !unreadOnly && "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              Unread
            </button>
            <button
              type="button"
              onClick={() => setFilterStarred((v) => !v)}
              className={cn(
                chipVariants({ size: "sm", variant: filterStarred ? "active" : "outline" }),
                "cursor-pointer",
                !filterStarred &&
                  "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              {listCapabilities.stars ? (
                <StarIcon className="size-3" />
              ) : (
                <FlagIcon className="size-3" />
              )}
              {listCapabilities.stars ? "Starred" : "Flagged"}
            </button>
            <button
              type="button"
              onClick={() => setFilterAttachments((v) => !v)}
              className={cn(
                chipVariants({ size: "sm", variant: filterAttachments ? "active" : "outline" }),
                "cursor-pointer",
                !filterAttachments &&
                  "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
              )}
            >
              <PaperclipIcon className="size-3" />
              Attachments
            </button>
          </div>
          {trimmedFilterText && onGlobalSearch ? (
            <button
              type="button"
              onClick={() => onGlobalSearch(trimmedFilterText)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg bg-accent-surface/50 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent-surface hover:text-foreground"
            >
              <ArrowUpRightIcon className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Search all mail for{" "}
                <span className="font-medium text-foreground">“{trimmedFilterText}”</span>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <ScrollArea
        ref={scrollRef}
        data-group-messages-by-day={groupByDay || undefined}
        data-full-width-rows={fullWidthRows || undefined}
        onScroll={onListScroll}
        className="flex-1 rounded-xl"
        contentClassName={filteredMessages.length === 0 ? "h-full" : undefined}
        viewportClassName={[
          "message-list-scroll pt-[9px]",
          // Clear of the selection's toolbar too, while there is one.
          checked.size > 0
            ? "pb-[calc(var(--agent-corner-clearance,0px)+4rem)]"
            : "pb-agent-corner",
        ].join(" ")}
      >
        {signedOutAccount && !isCombined && !search && filteredMessages.length === 0 ? (
          <SignedOutMailbox account={signedOutAccount} />
        ) : isLoading ? (
          <div className="flex flex-col gap-0">
            {["row-1", "row-2", "row-3", "row-4", "row-5", "row-6", "row-7", "row-8"].map((key) => (
              <div key={key} className="message-list-group">
                <div className="message-list-row flex flex-col gap-2.5 pl-5 pr-3">
                  <div className="flex items-center gap-1.5">
                    <div className="size-4 shrink-0 animate-skeleton rounded-sm bg-secondary" />
                    <div className="h-3 w-32 animate-skeleton rounded-full bg-secondary" />
                  </div>
                  <div className="h-3.5 w-48 animate-skeleton rounded-full bg-accent-surface" />
                  <div className="h-3 w-40 animate-skeleton rounded-full bg-accent-surface" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredMessages.length === 0 && (hasNextPage || isFetchingNextPage) ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <Spinner />
            <span className="text-sm text-muted-foreground">Loading more mail…</span>
          </div>
        ) : search && !liveSearchQuery ? (
          <SearchEmptyState
            accounts={accounts}
            scope={search.accountIds}
            onPickQuery={(q) => {
              setCommittedQuery(q);
              search.onQueryChange(q);
              search.onCommit(q);
            }}
          />
        ) : search && filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-8"
            media={<SearchXIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
            title={remoteSearch.isError ? "Search failed" : "No messages matched your search"}
            description={
              remoteSearch.isError
                ? String(remoteSearch.error?.message ?? "The mail server didn't answer.")
                : "Try different words or adjust your filters."
            }
          />
        ) : viewFiltering && filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-6"
            media={<SearchXIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
            title={`No matches in ${listName || "this list"}`}
            description="Only messages in this view are shown while filtering."
            actions={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {trimmedFilterText && onGlobalSearch ? (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => onGlobalSearch(trimmedFilterText)}
                  >
                    Search all mail
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={clearViewFilterValues}>
                  Clear filter
                </Button>
              </div>
            }
          />
        ) : filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-6"
            media={<InboxIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
            title={unreadOnly ? "No unread messages" : "No messages"}
            description={
              unreadOnly
                ? "Everything here has been read."
                : searchQuery
                  ? "No messages match your search."
                  : multipleLabels
                    ? "This label is empty."
                    : "This folder is empty."
            }
          />
        ) : (
          <div ref={listInnerRef} style={{ paddingTop, paddingBottom }}>
            {virtualItems.slice(startIdx, endIdx).map((entry) =>
              entry.kind === "day" ? (
                <div key={entry.key} data-virtual-key={entry.key}>
                  <MessageDayGroup
                    group={entry.group}
                    collapsed={entry.collapsed}
                    onToggle={() => toggleDay(entry.group)}
                  >
                    {null}
                  </MessageDayGroup>
                </div>
              ) : (
                renderMessage(entry.message)
              ),
            )}
            {isFetchingNextPage ? (
              <div className="flex items-center justify-center gap-1.5 py-3">
                <span
                  className="size-1.5 shrink-0 rounded-full bg-primary animate-status-pulse"
                  aria-hidden
                />
                <span className="text-xs text-muted-foreground">Loading more</span>
              </div>
            ) : null}
          </div>
        )}
      </ScrollArea>

      {checked.size > 0 ? (
        <div className="absolute inset-x-0 bottom-3 z-10 flex justify-center px-3">
          <div className="dropdown-glass flex items-center gap-0.5 rounded-xl px-2 py-1 shadow-overlay">
            <span className="pl-1 text-sm font-medium tabular-nums text-foreground">
              {checked.size}
            </span>
            <span className="pr-1 text-sm text-muted-foreground">selected</span>
            {checked.size < visibleMessages.length ? (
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
                  <IconButton
                    label="Delete Forever"
                    onClick={() => setConfirmDeleteRows(checkedRows)}
                  >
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
                  <IconButton
                    label="Delete Forever"
                    onClick={() => setConfirmDeleteRows(checkedRows)}
                  >
                    <Trash2Icon className="size-4 text-(--red)" />
                  </IconButton>
                </HintTooltip>
              </>
            ) : (
              <>
                <HintTooltip label="Archive">
                  <IconButton label="Archive" onClick={bulkArchive}>
                    <ArchiveIcon className="size-3.5" />
                  </IconButton>
                </HintTooltip>
                <HintTooltip label={bulkDiscards ? "Discard Drafts" : "Move to Trash"}>
                  <IconButton
                    label={bulkDiscards ? "Discard Drafts" : "Move to Trash"}
                    onClick={bulkTrash}
                  >
                    <Trash2Icon className="size-3.5" />
                  </IconButton>
                </HintTooltip>
                <HintTooltip label="Move to Junk">
                  <IconButton label="Move to Junk" onClick={bulkJunk}>
                    <ArchiveXIcon className="size-3.5" />
                  </IconButton>
                </HintTooltip>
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
      ) : null}

      <Dialog
        open={confirmDeleteRows != null}
        onOpenChange={(o) => {
          if (!o) setConfirmDeleteRows(null);
        }}
        title="Delete Forever"
        confirmLabel="Delete Forever"
        confirmVariant="primary"
        onConfirm={handleDeleteForeverConfirm}
      >
        <Text variant="small">
          Permanently delete{" "}
          {confirmDeleteRows && confirmDeleteRows.length === 1
            ? "this conversation"
            : `${confirmDeleteRows?.length ?? 0} conversations`}
          ? This cannot be undone.
        </Text>
      </Dialog>

      <LabelOverlay
        open={labelOverlay != null}
        onOpenChange={(o) => {
          if (!o) setLabelOverlay(null);
        }}
        mode={labelOverlay ?? "label"}
        accountId={selectedOwner}
        appliedLabelIds={selectedRow ? rowLabels(selectedRow) : []}
        currentLabelId={moveContextLabelId}
        onPick={handleOverlayPick}
      />
    </div>
  );
}

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const MessageList = memo(MessageListView);
