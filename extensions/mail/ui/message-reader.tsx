import { DockVisible } from "./compose/workspace";
import { draftRecipients } from "../client/address.ts";
import { track } from "@otter/client/usage";
import { useExtensionConversation } from "@otter/otter-web/extension-kit/extensions/slots";
import {
  Suspense,
  lazy,
  memo,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { findCachedThreadId } from "./list-cache";
import { useQueryClient } from "@tanstack/react-query";
import { Popover, PopoverTrigger, PopoverPopup } from "@otter/ui/components/popover";
import { Dialog } from "@otter/ui/components/dialog";
import { EmptyState } from "@otter/ui/components/empty-state";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { Text } from "@otter/ui/components/text";
import { MailIcon, MailWarningIcon, Trash2Icon, ListTodoIcon } from "lucide-react";
import { useAccounts, useMessage, useThread } from "../client/hooks.ts";
import { principalFor } from "../client/mailbox-cache.ts";
import { CategoryChip, InboxChip, LabelChip, isCategoryLabelId } from "./label-chip";
import { ConversationSummary } from "./conversation-summary";
import { dayKey, formatDayLabel, formatFullDate } from "../client/format.ts";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { ThreadFindBar } from "./thread-find";
import { type AliasMailboxEntry } from "../client/alias-mailboxes.ts";
import { type MailboxLabels } from "@otter/otter-web/extension-kit/mailboxes";
import type { QuoteContext } from "@otter/contracts/mail-model";
import type { MessageDetail, MessageSummary } from "../client/types.ts";
import {
  AttachmentPreview,
  type PreviewFile,
} from "@otter/otter-web/extension-kit/shell/attachment-preview";
import { attachmentPreview } from "@otter/client/file-preview";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ConversationRows } from "./conversation-rows";
import { conversationRows, inTrash, isDraft } from "./conversation";
import { InlineComposer, type InlineMode } from "./compose/inline-composer";
import { useDownloadAttachment, previewFile } from "./message-attachments";
import type { MessageAttachment } from "./message-images";
import { useReaderLayout } from "./use-reader-layout";
import { useReaderActions, type ReaderActions } from "./use-reader-actions";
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
          className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4"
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
  const principal = principalFor(useAccounts().data, props.accountId);
  return <Reader key={principal} {...props} />;
});

function useThreadId(accountId: string, messageId: string | null, loadedThreadId?: string) {
  const qc = useQueryClient();
  const cachedThreadId = useMemo(() => {
    if (!messageId) return null;
    return loadedThreadId || findCachedThreadId(qc, accountId, messageId);
  }, [qc, accountId, messageId, loadedThreadId]);
  return loadedThreadId || cachedThreadId || null;
}

function useResumedDraft(messageId: string | null) {
  const [resumed, setResumed] = useState<{ from: string | null; draftId: string } | null>(null);
  const stale = resumed !== null && resumed.from !== messageId;
  if (stale) setResumed(null);
  return {
    draftId: stale ? null : (resumed?.draftId ?? null),
    resume: (draftId: string) => setResumed({ from: messageId, draftId }),
    leave: () => setResumed(null),
  };
}

function isDraftInAnotherList(row: MessageSummary | null | undefined, listLabelId?: string | null) {
  return !!row && isDraft(row) && !!listLabelId && listLabelId !== "DRAFT";
}

function latestWrittenId(thread: MessageSummary[]) {
  return thread.findLast((row) => !isDraft(row) && !inTrash(row))?.id ?? null;
}

function useShownMessage({ accountId, messageId, alias, single, listLabelId }: MessageReaderProps) {
  const messageQuery = useMessage(accountId, messageId);
  const selected = messageQuery.data;
  const threadId = useThreadId(accountId, messageId, selected?.threadId);
  const threadQuery = useThread(messageId ? accountId : null, threadId, alias?.id);
  const threadMessages = threadQuery.data ?? [];
  const resumed = useResumedDraft(messageId);

  const showsWrittenMail = !single && isDraftInAnotherList(selected, listLabelId);
  const otherId = resumed.draftId ?? (showsWrittenMail ? latestWrittenId(threadMessages) : null);
  const other = useMessage(accountId, otherId);
  const loading =
    messageQuery.isLoading || (showsWrittenMail && threadQuery.isLoading) || other.isLoading;
  return { message: otherId ? other.data : selected, loading, threadId, threadMessages, resumed };
}

function Reader(props: MessageReaderProps) {
  const {
    accountId,
    messageId,
    alias,
    titleLeading,
    titleTrailing,
    autoFocusDraft = true,
    onDeselect = () => {},
  } = props;
  const { message, loading, threadId, threadMessages, resumed } = useShownMessage(props);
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
        <EmptyState className="flex-1" icon={MailIcon} title="Select a conversation" />
      </ReaderShell>
    );
  }

  if (loading || !message) {
    return (
      <ReaderShell leading={titleLeading} trailing={titleTrailing}>
        {loading ? <ReaderSkeleton /> : <MissingMessage deleted={message === null} />}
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
          onDone={resumed.draftId ? resumed.leave : onDeselect}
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
      resume={resumed.resume}
      threadMessages={threadMessages}
      threadId={threadId}
      findOpen={findOpen}
      closeFind={() => setFindOpen(false)}
    />
  );
}

function ReaderSkeleton() {
  return (
    <div className="mx-auto flex w-full max-w-(--reading-width) flex-col gap-3 px-6 py-5">
      <div className="h-5 w-64 animate-skeleton rounded-full bg-secondary" />
      <div className="h-4 w-48 animate-skeleton rounded-full bg-accent-surface" />
      <div className="h-4 w-40 animate-skeleton rounded-full bg-accent-surface" />
    </div>
  );
}

function MissingMessage({ deleted }: { deleted: boolean }) {
  return (
    <EmptyState
      className="flex-1"
      media={<MailWarningIcon className="size-10 stroke-[1.25] text-muted-foreground" />}
      title={deleted ? "Message deleted" : "Could not load message"}
      description={
        deleted
          ? "It's no longer in this mailbox."
          : "The message could not be retrieved. Try again."
      }
    />
  );
}

const MAX_QUOTE = 600;

function useQuoteText(
  accountId: string,
  message: MessageDetail,
  onQuote?: (quote: QuoteContext) => void,
) {
  const accounts = useAccounts().data;
  const quoteText = (selection: string) => {
    const text = selection.trim();
    if (!text) return;
    onQuote?.({
      text: text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE)}…` : text,
      account: accounts?.find((a) => a.id === accountId)?.email ?? accountId,
      accountId,
      threadId: message.threadId || message.id,
      subject: message.subject || "(no subject)",
      messageId: message.id,
    });
  };
  const quoteSelection = () => quoteText(window.getSelection()?.toString() ?? "");
  return { quoteText, quoteSelection };
}

function useReplies(drafts: MessageSummary[], resume: (draftId: string) => void) {
  const [mode, setMode] = useState<InlineMode | null>(null);
  const [offeredMode, setOfferedMode] = useState<InlineMode>("reply");
  const draftChoicesRef = useRef<HTMLDivElement>(null);
  const start = (wanted: InlineMode) => {
    setMode(wanted);
    track("reply_opened", { kind: wanted === "replyAll" ? "reply_all" : wanted });
  };
  const offerDrafts = () => {
    const choices = draftChoicesRef.current;
    choices?.scrollIntoView({ block: "nearest" });
    choices?.querySelector<HTMLButtonElement>("[data-continue]")?.focus({ preventScroll: true });
  };
  return {
    replyMode: mode,
    draftChoicesRef,
    openReply(wanted: InlineMode) {
      if (mode || wanted === "forward" || drafts.length === 0) return start(wanted);
      if (drafts.length === 1) return resume(drafts[0].id);
      setOfferedMode(wanted);
      offerDrafts();
    },
    startAnotherReply: () => start(offeredMode),
    closeReply: () => setMode(null),
  };
}

const isContinuable = (row: MessageSummary) =>
  isDraft(row) && !inTrash(row) && !row.labelIds.includes("SPAM");

type ConversationReaderProps = Omit<MessageReaderProps, "messageId" | "autoFocusDraft"> & {
  message: MessageDetail;
  resume: (id: string) => void;
  threadMessages: MessageSummary[];
  threadId: string | null;
  findOpen: boolean;
  closeFind: () => void;
};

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
  resume,
  threadMessages,
  threadId,
  findOpen,
  closeFind,
}: ConversationReaderProps) {
  const messageId = message.id;
  const [showDeleted, setShowDeleted] = useState(false);

  const drafts = threadMessages.filter(isContinuable);
  const view = conversationRows(
    message,
    threadMessages.filter((row) => !isDraft(row)),
    { single, listLabelId, showDeleted },
  );
  const { rows, deletedCount, lastRow } = view;
  const sameDay = dayKey(rows[0].date) === dayKey(rows[rows.length - 1].date);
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
  const handleDownloadAttachment = useDownloadAttachment(accountId);

  const { compactActions, summaryFits, readerRef } = useReaderLayout();
  const [summaryPinned, setSummaryPinned] = useState(
    () => localStorage.getItem("gmail:summary-pinned") !== "0",
  );
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryFile, setSummaryFile] = useState<PreviewFile | null>(null);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const summaryShown = summaryFits && summaryPinned;
  const besideSummary = summaryShown ? "pr-[18rem]" : undefined;
  const conversation = useExtensionConversation({ accountId, messageId, message });
  const { replyMode, draftChoicesRef, openReply, startAnotherReply, closeReply } = useReplies(
    drafts,
    resume,
  );
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const { quoteText, quoteSelection } = useQuoteText(accountId, message, onQuote);
  const dock = useContext(DockVisible);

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
      threadId={actions.conversationId}
      rows={rows}
      onComposeTo={onComposeTo}
      onSearchSender={onSearchSender}
      onOpenFile={handleOpenSummaryFile}
    />
  );

  return conversation.wrap(
    <>
      <div
        ref={readerRef}
        data-mail-conversation=""
        className="relative flex h-full min-h-0 min-w-0 flex-col"
      >
        <div
          data-toolbar=""
          className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4"
        >
          {titleLeading}
          <div className="-mx-(--workspace-gap) flex h-full min-w-0 flex-1 items-center gap-workspace overflow-x-auto px-(--workspace-gap) [scrollbar-width:none]">
            <ReaderToolbar
              actions={actions}
              compact={compactActions}
              onReply={openReply}
              onOpenChat={onOpenChat}
              menuItems={conversation.menuItems}
              onDelete={() => setConfirmDeleteOpen(true)}
            />
          </div>
          <div className="toolbar-group">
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
              <Popover open={summaryOpen} onOpenChange={setSummaryOpen}>
                <HintTooltip label="Summary" side="bottom">
                  <PopoverTrigger
                    render={<IconButton label="Toggle summary" active={summaryOpen} />}
                  >
                    <ListTodoIcon className="size-4" />
                  </PopoverTrigger>
                </HintTooltip>
                <PopoverPopup
                  align="end"
                  sideOffset={6}
                  padding="none"
                  aria-label="Conversation summary"
                >
                  {summary}
                </PopoverPopup>
              </Popover>
            )}
          </div>
          {titleTrailing}
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col">
          <ThreadFindBar
            key={`${accountId}:${messageId}`}
            open={findOpen}
            onClose={closeFind}
            containerRef={threadContentRef}
            viewportRef={threadScrollRef}
          />

          <ConversationHeader
            className={besideSummary}
            message={message}
            actions={actions}
            day={sameDay ? rows[0].date : undefined}
          />
          <ConversationNotices
            className={besideSummary}
            siblings={single ? threadMessages.length - 1 : 0}
            actions={actions}
            onShowConversation={onShowConversation}
            onDeleteForever={() => setConfirmDeleteOpen(true)}
          />

          <ScrollArea
            ref={threadScrollRef}
            className="flex-1"
            viewportClassName={cn(
              "scroll-edges pb-[calc(var(--composer-height,0px)+0.75rem)] scroll-pb-(--composer-height)",
              besideSummary,
            )}
            onMouseUp={quoteSelection}
          >
            <div
              ref={threadContentRef}
              className={cn(
                "mx-auto w-full max-w-(--reading-width)",
                dock && !replyMode && "pb-14",
              )}
            >
              <ConversationRows
                key={threadMessages.length > 0 ? "thread" : "message"}
                rows={rows}
                selectedId={messageId}
                showDates={!sameDay}
                accountId={accountId}
                mailboxLabels={mailboxLabels}
                onTrash={actions.trashRow}
                onDownload={handleDownloadAttachment}
                onQuoteText={quoteText}
                onComposeTo={onComposeTo}
                onSearchSender={onSearchSender}
              />
              {!replyMode && drafts.length > 0 && (
                <DraftChoices
                  ref={draftChoicesRef}
                  drafts={drafts}
                  onStartAnother={startAnotherReply}
                  onContinue={resume}
                />
              )}
              <ShowDeletedButton count={deletedCount} onShow={() => setShowDeleted(true)} />
            </div>
          </ScrollArea>

          {summaryShown ? (
            <aside className="absolute right-4 top-5 z-10 max-h-[calc(100%-2.5rem-var(--composer-height,0px))] overflow-y-auto border-l border-border/70">
              {summary}
            </aside>
          ) : null}
        </div>

        {replyMode ? (
          <InlineComposer
            accountId={accountId}
            alias={alias}
            mode={replyMode}
            lastMessage={lastRow}
            baseSubject={message.subject}
            threadId={message.threadId || message.id}
            onClose={closeReply}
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

function ConversationHeader({
  className,
  message,
  actions,
  day,
}: {
  className?: string;
  message: MessageDetail;
  actions: ReaderActions;
  day?: number;
}) {
  const { isThread, rows, subject } = actions.view;
  return (
    <div className={cn("max-h-[30%] shrink-0 overflow-y-auto", className)}>
      <div className="mx-auto flex w-full max-w-(--reading-width) flex-wrap items-center gap-x-2 gap-y-1 px-6 pt-5 pb-2">
        <h1
          className="select-text text-xl font-semibold leading-7 tracking-tight text-foreground [overflow-wrap:anywhere] font-reading margin:font-medium margin:[text-box:trim-both_cap_alphabetic]"
          title={isThread ? `${rows.length} messages` : formatFullDate(message.date)}
        >
          {subject || "(no subject)"}
        </h1>
        <ConversationLabels actions={actions} />
        {day !== undefined ? (
          <span className="ms-auto text-xs text-muted-foreground">{formatDayLabel(day)}</span>
        ) : null}
      </div>
    </div>
  );
}

function ConversationNotices({
  className,
  siblings,
  actions,
  onShowConversation,
  onDeleteForever,
}: {
  className?: string;
  siblings: number;
  actions: ReaderActions;
  onShowConversation?: () => void;
  onDeleteForever: () => void;
}) {
  return (
    <>
      {siblings > 0 ? (
        <div className={cn("shrink-0", className)}>
          <div className="mx-auto flex w-full max-w-(--reading-width) items-center gap-2 px-6 py-1.5">
            <span className="text-sm text-muted-foreground">
              One message of {siblings + 1} in this conversation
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
      {actions.view.isTrashed ? (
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
              onClick={onDeleteForever}
            >
              Delete forever
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function ConversationLabels({ actions }: { actions: ReaderActions }) {
  const { view, messageLabels, removeLabel, removeInbox, capabilities } = actions;
  const inInbox = view.labelIds.includes("INBOX");
  const categoryIds = capabilities.categories ? view.labelIds.filter(isCategoryLabelId) : [];
  if (!inInbox && categoryIds.length === 0 && messageLabels.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {inInbox ? <InboxChip onRemove={removeInbox} /> : null}
      {categoryIds.map((id) => (
        <CategoryChip key={id} id={id} onRemove={() => removeLabel(id)} />
      ))}
      {messageLabels.map((label) => (
        <LabelChip
          key={label.id}
          label={label}
          onRemove={capabilities.multipleLabels ? () => removeLabel(label.id) : undefined}
        />
      ))}
    </span>
  );
}

function DraftChoices({
  ref,
  drafts,
  onStartAnother,
  onContinue,
}: {
  ref: Ref<HTMLDivElement>;
  drafts: MessageSummary[];
  onStartAnother: () => void;
  onContinue: (draftId: string) => void;
}) {
  return (
    <div ref={ref} className="mx-5 mt-3 rounded-2xl border border-border/60 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">
          {drafts.length === 1 ? "Continue draft" : `Continue a draft (${drafts.length})`}
        </span>
        <Button size="sm" variant="ghost" onClick={onStartAnother}>
          Start another reply
        </Button>
      </div>
      {drafts.map((row) => (
        <button
          data-continue=""
          type="button"
          className="flex w-full cursor-pointer flex-col rounded-lg p-2 text-left text-sm hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring"
          key={row.id}
          onClick={() => onContinue(row.id)}
        >
          <span className="w-full truncate">
            {draftRecipients(row.to).label || "No recipients"} · {row.subject || "(no subject)"}
          </span>
          <span className="w-full truncate text-muted-foreground">{row.snippet}</span>
        </button>
      ))}
    </div>
  );
}

function ShowDeletedButton({ count, onShow }: { count: number; onShow: () => void }) {
  if (count === 0) return null;
  return (
    <div className="px-3 py-px">
      <button
        type="button"
        onClick={onShow}
        className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <span className="flex size-9 shrink-0 items-center justify-center">
          <Trash2Icon className="size-4" aria-hidden />
        </span>
        {count === 1 ? "1 deleted message" : `${count} deleted messages`}
      </button>
    </div>
  );
}
