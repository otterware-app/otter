import { useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { useExtensionConversation } from "../extensions/slots";
import { Suspense, lazy, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { findCachedThreadId } from "./list-cache";
import { useQueryClient } from "@tanstack/react-query";
import { Popover } from "@base-ui/react/popover";
import { Dialog } from "@otter/ui/components/dialog";
import { EmptyState } from "@otter/ui/components/empty-state";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { Text } from "@otter/ui/components/text";
import { MailIcon, MailWarningIcon, Trash2Icon, ListTodoIcon } from "lucide-react";
import { useAccounts, useMessage, useThread } from "@otter/client/mail/hooks";
import { CategoryChip, InboxChip, LabelChip, isCategoryLabelId } from "./label-chip";
import { ConversationSummary } from "./conversation-summary";
import { formatFullDate } from "@otter/client/mail/format";
import { useCommandHandlers } from "../keybindings/dispatch";
import { ThreadFindBar } from "./thread-find";
import { type AliasMailboxEntry } from "@otter/client/mail/alias-mailboxes";
import { type MailboxLabels } from "../mailboxes";
import type { QuoteContext } from "@otter/client/agents/chat-context";
import type { MessageDetail, MessageSummary } from "@otter/client/mail/types";
import { AttachmentPreview, type PreviewFile } from "./attachment-preview";
import { attachmentPreview } from "@otter/client/file-preview";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ConversationRows } from "./conversation-rows";
import { conversationRows, isDraft } from "./conversation";
import { InlineComposer, type InlineMode } from "./compose/inline-composer";
import { useDownloadAttachment, previewFile } from "./message-attachments";
import type { MessageAttachment } from "./message-images";
import { useReaderLayout } from "./use-reader-layout";
import { useReaderActions } from "./use-reader-actions";
import { ReaderToolbar } from "./reader-toolbar";

const DraftEditor = lazy(() =>
  import("./compose/draft-editor").then((m) => ({ default: m.DraftEditor })),
);
type MessageReaderProps = {
  accountId: string;
  messageId: string | null;
  listLabelId?: string | null;
  alias?: AliasMailboxEntry;
  /** Where the list mixes mailboxes: the reader says which one each message came to. */
  mailboxLabels?: MailboxLabels;
  /** Browsing the list previews drafts without taking focus from navigation. */
  autoFocusDraft?: boolean;
  single?: boolean;
  onShowConversation?: () => void;
  onDeselect?: () => void;
  onAdvance?: () => void;
  onOpenChat?: () => void;
  onQuote?: (quote: QuoteContext) => void;
  onComposeTo?: (email: string) => void;
  onSearchSender?: (email: string) => void;
  titleTrailing?: ReactNode;
  titleLeading?: ReactNode;
};

function ReaderShell({
  children,
  leading,
  trailing,
}: {
  children: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="flex h-full min-w-0 flex-col">
      {leading || trailing ? (
        <div
          data-toolbar=""
          className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-4"
        >
          {leading}
          <span className="min-w-0 flex-1" />
          {trailing}
        </div>
      ) : null}
      {children}
    </div>
  );
}

export const MessageReader = memo(function MessageReader(props: MessageReaderProps) {
  const {
    accountId,
    messageId,
    alias,
    titleLeading,
    titleTrailing,
    autoFocusDraft = true,
    onDeselect,
  } = props;
  const qc = useQueryClient();
  const messageQuery = useMessage(accountId, messageId);
  const message = messageQuery.data;
  const cachedThreadId = useMemo(() => {
    if (!messageId) return null;
    if (message?.threadId) return message.threadId;
    return findCachedThreadId(qc, accountId, messageId);
  }, [qc, accountId, messageId, message?.threadId]);
  const threadId = message?.threadId || cachedThreadId || null;

  const threadQuery = useThread(messageId ? accountId : null, threadId, alias?.id);
  const threadMessages = threadQuery.data ?? [];
  const [findOpen, setFindOpen] = useState(false);
  if (!messageId && findOpen) setFindOpen(false);
  useCommandHandlers({
    "message.find": () => {
      if (!messageId) return false;
      setFindOpen(true);
    },
  });
  if (!messageId) {
    return (
      <ReaderShell>
        <EmptyState
          className="flex-1"
          media={<MailIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
          title="Select a conversation"
          description="Choose a message from the list to read it here."
        />
      </ReaderShell>
    );
  }

  if (messageQuery.isLoading) {
    return (
      <ReaderShell leading={titleLeading} trailing={titleTrailing}>
        <div className="mx-auto flex w-full max-w-(--reading-width) flex-col gap-3 px-6 py-5">
          <div className="h-5 w-64 animate-skeleton rounded-full bg-secondary" />
          <div className="h-4 w-48 animate-skeleton rounded-full bg-accent-surface" />
          <div className="h-4 w-40 animate-skeleton rounded-full bg-accent-surface" />
        </div>
      </ReaderShell>
    );
  }

  if (!message) {
    return (
      <ReaderShell leading={titleLeading} trailing={titleTrailing}>
        <EmptyState
          className="flex-1"
          media={<MailWarningIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
          title={message === null ? "Message deleted" : "Could not load message"}
          description={
            message === null
              ? "It's no longer in this mailbox."
              : "The message could not be retrieved. Try again."
          }
        />
      </ReaderShell>
    );
  }

  if (isDraft(message)) {
    return (
      <Suspense fallback={null}>
        <DraftEditor
          key={`${accountId}:${message.id}`}
          accountId={accountId}
          detail={message}
          autoFocus={autoFocusDraft}
          threadMessages={threadMessages}
          onDone={onDeselect ?? (() => {})}
          titleTrailing={titleTrailing}
          titleLeading={titleLeading}
        />
      </Suspense>
    );
  }

  return (
    <ConversationReader
      key={JSON.stringify([accountId, messageId, alias?.id])}
      {...props}
      message={message}
      threadMessages={threadMessages}
      threadId={threadId}
      findOpen={findOpen}
      closeFind={() => setFindOpen(false)}
    />
  );
});

function ConversationReader({
  accountId,
  listLabelId = null,
  alias,
  mailboxLabels,
  single = false,
  onShowConversation,
  onDeselect,
  onAdvance,
  onOpenChat,
  onQuote,
  onComposeTo,
  onSearchSender,
  titleTrailing,
  titleLeading,
  message,
  threadMessages,
  threadId,
  findOpen,
  closeFind,
}: Omit<MessageReaderProps, "messageId" | "autoFocusDraft"> & {
  message: MessageDetail;
  threadMessages: MessageSummary[];
  threadId: string | null;
  findOpen: boolean;
  closeFind: () => void;
}) {
  const messageId = message.id;
  const [showDeleted, setShowDeleted] = useState(false);

  const view = conversationRows(message, threadMessages, { single, listLabelId, showDeleted });
  const {
    rows,
    isThread,
    subject,
    isTrashed,
    deletedCount,
    lastRow,
    labelIds: conversationLabelIds,
  } = view;
  const actions = useReaderActions({
    accountId,
    message,
    threadId,
    threadMessages,
    listLabelId,
    view,
    onAdvance,
    onDeselect,
  });
  const {
    messageLabels,
    removeLabel,
    conversationId,
    capabilities: { categories, multipleLabels },
  } = actions;
  const handleDownloadAttachment = useDownloadAttachment(accountId);

  const {
    compactActions,
    titleInBand,
    summaryFits,
    readerRef,
    leadingRef,
    actionsRef,
    titleMeasureRef,
  } = useReaderLayout(JSON.stringify([subject, conversationLabelIds, single]), actions.labels);
  const [summaryPinned, setSummaryPinned] = useState(
    () => localStorage.getItem("gmail:summary-pinned") !== "0",
  );
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryFile, setSummaryFile] = useState<PreviewFile | null>(null);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const summaryShown = summaryFits && summaryPinned;
  const conversation = useExtensionConversation({ accountId, messageId, message });
  const [inline, setInline] = useState<InlineMode | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const readerAccounts = useAccounts();

  // Quote-from-selection: a highlighted excerpt (parent DOM or an HTML iframe)
  // is reported up; when the chat panel is open, home-view attaches it as a
  // "quote" context item. Text is captured on mouse-up so it survives the
  // focus moving into the composer (which clears the DOM selection).
  const emitQuote = (text: string) => {
    if (!message || !text.trim()) return;
    const trimmed = text.trim();
    onQuote?.({
      text: trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed,
      account: readerAccounts.data?.find((a) => a.id === accountId)?.email ?? accountId,
      accountId,
      threadId: message.threadId || message.id,
      subject: message.subject || "(no subject)",
      messageId: message.id,
    });
  };
  const onParentMouseUp = () => {
    emitQuote(window.getSelection()?.toString() ?? "");
  };

  // Escape closes the inline composer before anything else: registered in the
  // capture phase so home-view's Escape-deselects-message listener never fires
  // while a draft is open (dialogs keep their own Escape handling).
  const inlineRef = useLatest(inline);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !inlineRef.current) return;
      const el = e.target as Element | null;
      if (el && typeof el.closest === "function" && el.closest('[role="dialog"]')) return;
      if (el && typeof el.closest === "function" && el.closest('[data-ac-open="true"]')) return;
      e.preventDefault();
      e.stopPropagation();
      setInline(null);
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [inlineRef]);

  const openInline = (mode: InlineMode) => {
    setInline(mode);
    track("reply_opened", { kind: mode === "replyAll" ? "reply_all" : mode });
  };
  const handleOpenSummaryFile = (fileMessageId: string, attachment: MessageAttachment) => {
    const save = () =>
      handleDownloadAttachment(
        fileMessageId,
        attachment.id,
        attachment.filename,
        attachment.mimeType,
      );
    if (!attachmentPreview(attachment.filename, attachment.mimeType)) return save();
    setSummaryOpen(false);
    setSummaryFile(previewFile(accountId, fileMessageId, attachment, save));
  };

  const summary = (
    <ConversationSummary
      accountId={accountId}
      threadId={conversationId}
      rows={rows}
      onComposeTo={onComposeTo}
      onSearchSender={onSearchSender}
      onOpenFile={handleOpenSummaryFile}
    />
  );

  // In the title band it's sized like the list's title beside it; above the messages, a heading.
  const renderTitle = (inBand: boolean) => (
    <>
      <h1
        className={cn(
          "no-drag select-text font-semibold text-foreground [overflow-wrap:anywhere] font-reading margin:font-medium",
          // A serif sits high in its line box: trimmed to cap height and baseline, it centers.
          "margin:[text-box:trim-both_cap_alphabetic]",
          inBand ? "text-md leading-5" : "text-xl leading-7 tracking-[-0.01em]",
        )}
        title={isThread ? `${rows.length} messages` : formatFullDate(message.date)}
      >
        {subject || "(no subject)"}
      </h1>
      {conversationLabelIds.includes("INBOX") ||
      (categories && conversationLabelIds.some(isCategoryLabelId)) ||
      messageLabels.length > 0 ? (
        <span className="flex flex-wrap items-center gap-1">
          {conversationLabelIds.includes("INBOX") ? (
            <InboxChip onRemove={actions.removeInbox} />
          ) : null}
          {(categories ? conversationLabelIds.filter(isCategoryLabelId) : []).map((id) => (
            <CategoryChip key={id} id={id} onRemove={() => removeLabel(id)} />
          ))}
          {messageLabels.map((label) => (
            <LabelChip
              key={label.id}
              label={label}
              onRemove={multipleLabels ? () => removeLabel(label.id) : undefined}
            />
          ))}
        </span>
      ) : null}
    </>
  );

  return conversation.wrap(
    <>
      <div ref={readerRef} className="relative flex h-full min-h-0 min-w-0 flex-col">
        {/* The title band: the subject and its labels when they fit, the
            everyday actions, a "more" menu, then the window's panel toggle. */}
        <div
          data-toolbar=""
          className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-4"
        >
          {titleLeading ? (
            <span ref={leadingRef} className="flex shrink-0 items-center gap-1">
              {titleLeading}
            </span>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-2 pl-2 pr-3">
            {titleInBand ? renderTitle(true) : null}
          </div>

          <span ref={actionsRef} className="flex shrink-0 items-center gap-1">
            <ReaderToolbar
              actions={actions}
              compact={compactActions}
              onReply={openInline}
              onOpenChat={onOpenChat}
              menuItems={conversation.menuItems}
              onDelete={() => setConfirmDeleteOpen(true)}
            />
            {summaryFits ? (
              <HintTooltip label={summaryPinned ? "Hide summary" : "Show summary"} side="bottom">
                <IconButton
                  label="Toggle summary"
                  active={summaryPinned}
                  onClick={() => {
                    localStorage.setItem("gmail:summary-pinned", summaryPinned ? "0" : "1");
                    setSummaryPinned(!summaryPinned);
                  }}
                >
                  <ListTodoIcon className="size-4" />
                </IconButton>
              </HintTooltip>
            ) : (
              <Popover.Root open={summaryOpen} onOpenChange={setSummaryOpen}>
                <HintTooltip label="Summary" side="bottom">
                  <Popover.Trigger
                    render={<IconButton label="Toggle summary" active={summaryOpen} />}
                  >
                    <ListTodoIcon className="size-4" />
                  </Popover.Trigger>
                </HintTooltip>
                <Popover.Portal>
                  <Popover.Positioner
                    side="bottom"
                    align="end"
                    sideOffset={6}
                    collisionPadding={8}
                    className="z-[130]"
                  >
                    <Popover.Popup className="outline-none">{summary}</Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>
            )}

            {titleTrailing ? (
              <span className="ml-1 flex items-center gap-1">{titleTrailing}</span>
            ) : null}
          </span>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* The subject on one line, unseen: how much room it needs in the band. */}
          <div
            ref={titleMeasureRef}
            aria-hidden
            inert
            className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-2 whitespace-nowrap"
          >
            {renderTitle(true)}
          </div>

          <ThreadFindBar
            key={`${accountId}:${messageId ?? ""}`}
            open={findOpen}
            onClose={closeFind}
            containerRef={threadContentRef}
            viewportRef={threadScrollRef}
          />

          {/* Beside the pinned summary, as the messages are (the viewport's pr-[18rem]). */}
          {titleInBand ? null : (
            <div className={cn("shrink-0", summaryShown && "pr-[18rem]")}>
              <div className="mx-auto flex w-full max-w-(--reading-width) flex-wrap items-center gap-x-2 gap-y-1 px-6 pb-2 pt-1 margin:pt-5 margin:pb-3">
                {renderTitle(false)}
              </div>
            </div>
          )}

          {single && threadMessages.length > 1 ? (
            <div className={cn("shrink-0", summaryShown && "pr-[18rem]")}>
              <div className="mx-auto flex w-full max-w-(--reading-width) items-center gap-2 px-6 py-1.5">
                <span className="text-sm text-muted-foreground">
                  One message of {threadMessages.length} in this conversation
                </span>
                <span className="flex-1" />
                <Button
                  size="sm"
                  className="rounded-pill border-border/60"
                  onClick={onShowConversation}
                >
                  Show conversation
                </Button>
              </div>
            </div>
          ) : null}

          {isTrashed ? (
            <div className="mx-auto w-full max-w-(--reading-width) shrink-0 px-5 pt-3">
              <div className="flex items-center gap-2 rounded-2xl border border-warning/32 bg-warning-surface py-2 pl-4 pr-2">
                <Trash2Icon className="size-4 shrink-0 text-warning-foreground" />
                <span className="text-sm text-warning-foreground">
                  This conversation is in the Trash
                </span>
                <span className="flex-1" />
                <Button size="sm" className="rounded-pill" onClick={actions.restore}>
                  Restore
                </Button>
                <Button
                  size="sm"
                  className="rounded-pill text-destructive-foreground"
                  onClick={() => setConfirmDeleteOpen(true)}
                >
                  Delete forever
                </Button>
              </div>
            </div>
          ) : null}

          {/* Conversation */}
          <ScrollArea
            ref={threadScrollRef}
            className="flex-1"
            viewportClassName={cn("pb-agent-corner", summaryShown && "pr-[18rem]")}
            onMouseUp={onParentMouseUp}
          >
            <div ref={threadContentRef} className="mx-auto w-full max-w-(--reading-width)">
              <ConversationRows
                key={threadMessages.length > 0 ? "thread" : "message"}
                rows={rows}
                selectedId={messageId}
                accountId={accountId}
                mailboxLabels={mailboxLabels}
                onTrash={actions.trashRow}
                onDownload={handleDownloadAttachment}
                onQuoteText={emitQuote}
                onComposeTo={onComposeTo}
                onSearchSender={onSearchSender}
              />
              {deletedCount > 0 ? (
                <div className="px-3 py-px">
                  <button
                    type="button"
                    onClick={() => setShowDeleted(true)}
                    className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center">
                      <Trash2Icon className="size-4" aria-hidden />
                    </span>
                    {deletedCount === 1 ? "1 deleted message" : `${deletedCount} deleted messages`}
                  </button>
                </div>
              ) : null}
            </div>
          </ScrollArea>

          {/* Pinned in the reader's top-right corner, still while the conversation scrolls. */}
          {summaryShown ? <aside className="absolute right-4 top-3 z-10">{summary}</aside> : null}
        </div>

        {/* In-thread composer, hidden until replying/forwarding */}
        {lastRow && inline ? (
          <InlineComposer
            accountId={accountId}
            alias={alias}
            mode={inline}
            onModeChange={setInline}
            lastMessage={lastRow}
            baseSubject={message.subject}
            threadId={message.threadId || message.id}
            onClose={() => setInline(null)}
          />
        ) : null}
      </div>

      <Dialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title="Delete Forever"
        confirmLabel="Delete Forever"
        confirmVariant="primary"
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          actions.deleteForever();
        }}
      >
        <Text variant="small">Permanently delete this conversation? This cannot be undone.</Text>
      </Dialog>
      <AttachmentPreview file={summaryFile} onClose={() => setSummaryFile(null)} />
    </>,
  );
}
