import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import type React from "react";
import type { ReactNode } from "react";
import { memo, useEffect, useRef, useState } from "react";
import { useUnreadStyle } from "@otter/otter-web/extension-kit/theme/interface-settings";
import type { UnreadStyle } from "../client/unread-style.ts";
import { SnoozeDialog } from "./mail-schedule";
import { CheckIcon, FlagIcon, CircleChevronDownIcon, PaperclipIcon } from "lucide-react";
import { LabelChip, InboxChip, ImportantMarker } from "./label-chip";
import { SenderAvatar } from "./sender-avatar";
import { decodeEntities } from "./text";
import { draftRecipients, senderFirstName, senderLabel } from "../client/address.ts";
import type { MailAccount, MailLabel, MessageSummary } from "../client/types.ts";
import { formatRelativeDate } from "../client/format.ts";
import { resolveCombinedMeta, type CombinedList, type ResolveLabel } from "../client/rows.ts";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";
import { rowActions, RowHoverActions, RowMenu } from "./row-actions";
import type { Triage } from "./use-triage";

type RowHandlers = {
  toggleChecked: (m: MessageSummary) => void;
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

type MessageRowProps = {
  message: MessageSummary;
  selected: boolean;
  checked: boolean;
  selecting: boolean;
  selectionMenu?: ReactNode;
  accountId: string;
  ownAddresses: string[];
  resolveLabel: ResolveLabel;
  combined: CombinedList | null;
  accounts: MailAccount[];
  showInboxChip: boolean;
  archiveFrom: (labelIds: string[]) => string | null;
  viewLabelIds: ReadonlySet<string>;
  expanded: boolean;
  unreadStyle: UnreadStyle;
  handlers: RowHandlers;
  triage: Triage;
};

export const ListRow = memo(function ListRow({
  message,
  selected,
  checked,
  selecting,
  selectionMenu,
  accountId,
  ownAddresses,
  resolveLabel,
  combined,
  accounts,
  showInboxChip,
  archiveFrom,
  viewLabelIds,
  expanded,
  unreadStyle,
  handlers,
  triage,
}: MessageRowProps) {
  const combinedMeta = resolveCombinedMeta(message, combined, accounts);
  const onAdvance = () => handlers.advance(message);
  const actions = rowActions(
    message,
    accountId,
    viewLabelIds,
    archiveFrom,
    triage,
    onAdvance,
    () => {
      // Close the reader so opening a conversation doesn't immediately undo Mark as unread.
      if (selected) handlers.deselect();
    },
  );
  const { ownerAccountId, labelIds, unread, flagged } = actions;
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

  const isDraft = message.labelIds.includes("DRAFT");
  // A conversation is named by everyone who wrote in it, as in Gmail, with its draft after them;
  // a draft is named by whom it's to in Drafts, or while no one has written yet.
  const writers = message.threadSenders ?? [];
  const draftRow = isDraft && (writers.length === 0 || viewLabelIds.has("DRAFT"));
  const recipients = draftRow ? draftRecipients(message.to) : undefined;
  const draftTo = recipients?.label;
  const kind = /^\s*(fw|fwd):/i.test(message.subject ?? "")
    ? "Forward"
    : /^\s*re:/i.test(message.subject ?? "") || message.draftInThread || writers.length
      ? "Reply"
      : "New";
  const isMe = (email: string) => ownAddresses.some((a) => a.toLowerCase() === email.toLowerCase());
  const writersText =
    writers.length === 1
      ? senderLabel(writers[0].name, writers[0].email, ownerAccountId)
      : (writers.length > 3 ? [writers[0], null, ...writers.slice(-2)] : writers)
          .map((w) => (!w ? "…" : isMe(w.email) ? "me" : senderFirstName(w.name, w.email)))
          .join(", ");
  const person = recipients?.first?.email
    ? recipients.first
    : (writers.findLast((w) => !isMe(w.email)) ?? {
        name: message.fromName,
        email: message.fromEmail,
      });

  return (
    <div
      className="group/row relative"
      onPointerEnter={() => {
        setHovered(true);
        handlers.prefetch(message);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <ContextMenuTrigger
          render={
            <button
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
              onPointerDown={() => handlers.prefetch(message)}
              onClick={(event) => handlers.rowClick(event, message)}
              draggable
              onDragStart={(event) => handlers.dragStart(event, message)}
              // shift-click must not start a text selection
              onMouseDown={(e) => {
                if (e.shiftKey) e.preventDefault();
              }}
              className={[
                "message-list-row group relative flex w-full cursor-pointer select-none flex-col overflow-hidden text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                selected
                  ? "bg-row-highlight inset-ring inset-ring-overlay-edge"
                  : checked
                    ? "bg-sidebar-row-selected"
                    : !unread && look.shadeRead
                      ? "bg-accent-surface group-hover/row:bg-sidebar-row-selected"
                      : "group-hover/row:bg-sidebar-row-hover",
                unread && look.marker === "bar" ? UNREAD_BAR : "",
              ].join(" ")}
            />
          }
        >
          <div className="message-list-row-header flex h-5 items-center justify-between gap-workspace">
            <span className="message-list-sender flex min-w-0 flex-1 items-center gap-workspace">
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
                    handlers.toggleChecked(message);
                  }}
                  className={cn(
                    "absolute inset-0 flex items-center justify-center rounded-sm border before:absolute before:-inset-1.5",
                    checked
                      ? "border-foreground bg-foreground text-background"
                      : "border-input bg-canvas text-transparent hover:border-muted-foreground",
                    !selecting && !checked && "invisible group-hover/row:visible",
                  )}
                >
                  <CheckIcon className="size-3" strokeWidth={3} />
                </span>
              </span>
              {draftRow ? (
                <span className="shrink-0 text-xs font-medium text-destructive-foreground">
                  Draft · {kind}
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
            <div className="message-list-meta flex shrink-0 items-center gap-workspace">
              {threadCount > 1 ? (
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label={expanded ? "Hide messages" : `Show ${threadCount} messages`}
                  aria-expanded={expanded}
                  onClick={(e) => {
                    e.stopPropagation();
                    handlers.toggleExpanded(message);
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
                unread ? look.subject : selected ? "text-foreground" : look.readSubject,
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
        {flagged ? (
          <button
            type="button"
            onClick={actions.toggleStar}
            className="message-list-flag"
            aria-label="Unflag"
          >
            <FlagIcon className="size-4 fill-current text-(--red)" />
          </button>
        ) : null}
        {selecting || !hovered ? null : (
          <RowHoverActions actions={actions} onSnooze={() => setSnoozeOpen(true)} />
        )}
        <ContextMenuContent>
          {menuOpen
            ? (selectionMenu ?? (
                <RowMenu
                  actions={actions}
                  onOpen={() => handlers.open(message)}
                  onSelectAll={handlers.selectAll}
                  onChatAgent={() => handlers.chatAgent(message)}
                  onSnooze={() => setSnoozeOpen(true)}
                  onDeleteForever={() => handlers.deleteForever(message)}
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
});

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
  "before:absolute before:inset-y-(--workspace-gap) before:left-1.5 before:w-[3px] before:rounded-full before:bg-primary";

export function ThreadMessageRow({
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
        "message-list-thread-row group relative flex w-full cursor-pointer select-none flex-col gap-0.5 rounded-lg py-(--message-row-inset) pr-(--message-row-end) pl-8.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        selected
          ? "bg-row-highlight inset-ring inset-ring-overlay-edge"
          : !message.unread && look.shadeRead
            ? "bg-accent-surface hover:bg-sidebar-row-selected"
            : "hover:bg-sidebar-row-hover",
        message.unread && look.marker === "bar" && UNREAD_BAR,
      )}
    >
      <span className="flex items-center justify-between gap-workspace">
        <span className="relative flex min-w-0 items-center gap-workspace">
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
      <span className="flex items-center gap-workspace">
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
