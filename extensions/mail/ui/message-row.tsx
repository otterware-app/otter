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
import { senderLabel } from "../client/address.ts";
import type { MailAccount, MailLabel, MessageSummary } from "../client/types.ts";
import { formatRelativeDate } from "../client/format.ts";
import { resolveCombinedMeta, type CombinedList, type ResolveLabel } from "../client/rows.ts";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";
import { rowTitle } from "./row-title";
import {
  UNREAD_LOOKS,
  isReadShaded,
  showsUnreadDot,
  timeColor,
  unreadBar,
  type RowState,
} from "./unread-looks";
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
  const closeReader = () => {
    if (selected) handlers.deselect();
  };
  const actions = rowActions(
    message,
    accountId,
    viewLabelIds,
    archiveFrom,
    triage,
    onAdvance,
    closeReader,
  );
  const { ownerAccountId, labelIds, unread, flagged } = actions;
  const state = { look: UNREAD_LOOKS[unreadStyle], unread, selected };
  const [hovered, setHovered] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const title = rowTitle(message, ownerAccountId, ownAddresses, viewLabelIds.has("DRAFT"));
  const userLabels = labelIds
    .filter((id) => !viewLabelIds.has(id))
    .map((id) => resolveLabel(ownerAccountId, id))
    .filter((label): label is MailLabel => label?.type === "user");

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
              data-draft={presentIf(message.labelIds.includes("DRAFT"))}
              data-flagged={presentIf(flagged)}
              data-unread={presentIf(unread)}
              data-read={presentIf(!unread)}
              data-selected={presentIf(selected)}
              data-checked={presentIf(checked)}
              onPointerDown={() => handlers.prefetch(message)}
              onClick={(event) => handlers.rowClick(event, message)}
              draggable
              onDragStart={(event) => handlers.dragStart(event, message)}
              onMouseDown={(event) => {
                if (event.shiftKey) event.preventDefault();
              }}
              className={[
                "message-list-row group relative flex w-full cursor-pointer select-none flex-col overflow-hidden text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                rowSurface(state, checked),
                unreadBar(state),
              ].join(" ")}
            />
          }
        >
          <div className="message-list-row-header flex h-5 items-center justify-between gap-workspace">
            <span className="message-list-sender flex min-w-0 flex-1 items-center gap-workspace">
              <RowPicture
                person={title.picture}
                accountId={ownerAccountId}
                state={state}
                checked={checked}
                selecting={selecting}
                onToggle={() => handlers.toggleChecked(message)}
              />
              <RowSender title={title} labelIds={labelIds} state={state} />
            </span>
            <div className="message-list-meta flex shrink-0 items-center gap-workspace">
              <ThreadCount
                count={message.threadCount ?? 1}
                expanded={expanded}
                onToggle={() => handlers.toggleExpanded(message)}
              />
              {combinedMeta ? (
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: combinedMeta.accountColor }}
                  title={combinedMeta.accountName}
                  aria-label={combinedMeta.accountName}
                />
              ) : null}
              <span className={cn("text-xs tabular-nums", timeColor(state))}>
                {formatRelativeDate(message.date)}
              </span>
            </div>
          </div>
          <RowPreview message={message} state={state} />
          <RowLabels
            inbox={showInboxChip && labelIds.includes("INBOX")}
            labels={userLabels}
            selected={selected}
          />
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
        {hovered && !selecting ? (
          <RowHoverActions actions={actions} onSnooze={() => setSnoozeOpen(true)} />
        ) : null}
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
          threadId={actions.threadId}
          onClose={() => setSnoozeOpen(false)}
          onDone={onAdvance}
        />
      )}
    </div>
  );
});

const presentIf = (condition: boolean) => condition || undefined;

function rowSurface(state: RowState, checked: boolean) {
  if (state.selected) return SELECTED_SURFACE;
  if (checked) return "bg-sidebar-row-selected";
  if (isReadShaded(state)) return "bg-accent-surface group-hover/row:bg-sidebar-row-selected";
  return "group-hover/row:bg-sidebar-row-hover";
}

const SELECTED_SURFACE = "bg-row-highlight inset-ring inset-ring-overlay-edge";

function UnreadDot() {
  return (
    <span
      className="absolute -left-3.5 top-1/2 size-2 -translate-y-1/2 rounded-full bg-primary"
      aria-hidden
    />
  );
}

function RowPicture({
  person,
  accountId,
  state,
  checked,
  selecting,
  onToggle,
}: {
  person: { name: string; email: string };
  accountId: string;
  state: RowState;
  checked: boolean;
  selecting: boolean;
  onToggle: () => void;
}) {
  return (
    <span className="relative flex shrink-0">
      {showsUnreadDot(state) ? <UnreadDot /> : null}
      <SenderAvatar
        name={person.name}
        email={person.email}
        accountId={accountId}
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
          onToggle();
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
  );
}

function RowSender({
  title: { name, draftKind },
  labelIds,
  state: { look, unread },
}: {
  title: ReturnType<typeof rowTitle>;
  labelIds: string[];
  state: RowState;
}) {
  return (
    <>
      {draftKind ? <DraftMark>Draft · {draftKind}</DraftMark> : null}
      <span
        className={cn(
          "message-list-sender-name min-w-0 truncate text-xs",
          unread && !draftKind ? look.sender : look.readSender,
        )}
      >
        {name}
      </span>
      {!draftKind && labelIds.includes("DRAFT") ? <DraftMark>Draft</DraftMark> : null}
      {labelIds.includes("IMPORTANT") ? <ImportantMarker muted /> : null}
    </>
  );
}

function DraftMark({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 text-xs font-medium text-destructive-foreground">{children}</span>
  );
}

function ThreadCount({
  count,
  expanded,
  onToggle,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (count <= 1) return null;
  return (
    <span
      role="button"
      tabIndex={-1}
      aria-label={expanded ? "Hide messages" : `Show ${count} messages`}
      aria-expanded={expanded}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className="-my-0.5 flex items-center gap-0.5 rounded-sm px-0.5 text-xs tabular-nums text-muted-foreground hover:text-foreground"
    >
      {count}
      <CircleChevronDownIcon
        className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
      />
    </span>
  );
}

function RowPreview({ message, state }: { message: MessageSummary; state: RowState }) {
  return (
    <div className="message-list-preview mt-1 flex min-w-0 flex-col gap-0.5">
      <span
        className={cn("message-list-subject truncate text-sm font-reading", subjectColor(state))}
      >
        {message.subject || "(no subject)"}
      </span>
      <span className="message-list-snippet truncate text-xs text-muted-foreground">
        {decodeEntities(message.snippet) || " "}
      </span>
    </div>
  );
}

function subjectColor({ look, unread, selected }: RowState) {
  if (unread) return look.subject;
  return selected ? "text-foreground" : look.readSubject;
}

const MAX_CHIPS = 2;

function RowLabels({
  inbox,
  labels,
  selected,
}: {
  inbox: boolean;
  labels: MailLabel[];
  selected: boolean;
}) {
  if (!inbox && labels.length === 0) return null;
  const hiddenCount = labels.length - MAX_CHIPS;
  return (
    <div className="message-list-labels mt-1.5 flex h-5 items-center gap-1 overflow-hidden">
      {inbox ? <InboxChip selected={selected} /> : null}
      {labels.slice(0, MAX_CHIPS).map((label) => (
        <LabelChip key={label.id} label={label} selected={selected} />
      ))}
      {hiddenCount > 0 ? (
        <span className="text-2xs tabular-nums text-muted-foreground">+{hiddenCount}</span>
      ) : null}
    </div>
  );
}

function threadRowSurface(state: RowState) {
  if (state.selected) return SELECTED_SURFACE;
  return isReadShaded(state)
    ? "bg-accent-surface hover:bg-sidebar-row-selected"
    : "hover:bg-sidebar-row-hover";
}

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
  const state = { look, unread: message.unread, selected };
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      {...PLACE}
      data-read={presentIf(!message.unread)}
      data-selected={presentIf(selected)}
      className={cn(
        "message-list-thread-row group relative flex w-full cursor-pointer select-none flex-col gap-0.5 rounded-lg py-(--message-row-inset) pr-(--message-row-end) pl-8.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        threadRowSurface(state),
        unreadBar(state),
      )}
    >
      <span className="flex items-center justify-between gap-workspace">
        <span className="relative flex min-w-0 items-center gap-workspace">
          {showsUnreadDot(state) ? <UnreadDot /> : null}
          {isDraft ? <DraftMark>Draft</DraftMark> : null}
          <span
            className={cn(
              "message-list-sender-name min-w-0 truncate text-xs",
              message.unread ? look.sender : "text-foreground",
            )}
          >
            {senderLabel(message.fromName, message.fromEmail, message.accountId)}
          </span>
        </span>
        <span className={cn("shrink-0 text-xs tabular-nums", timeColor(state))}>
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
