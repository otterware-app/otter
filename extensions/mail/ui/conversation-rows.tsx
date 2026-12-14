import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { withOccurrenceKeys } from "../client/list-keys.ts";
import { useLatest } from "@otter/client/use-latest";
import {
  ExtensionMessageCards,
  useExtensionBodyLinks,
  useExtensionMessageBody,
  useExtensionMessageNote,
} from "@otter/otter-web/extension-kit/extensions/slots";
import type { MessageNote } from "@otter/otter-web/extension-kit/extensions/types";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { SenderHoverCard } from "./sender-hovercard";
import { UnsubscribeLink } from "./unsubscribe-link";
import {
  MARK_READ_DELAY,
  useInterfaceSetting,
} from "@otter/otter-web/extension-kit/theme/interface-settings";
import { useAccounts, useMessage, useModifyMessage } from "../client/hooks.ts";
import { SenderAvatar } from "./sender-avatar";
import { decodeEntities } from "./text";
import { parseAddressEntry, senderLabel, splitAddressList } from "../client/address.ts";
import { formatDayLabel, formatFullDate, formatTime } from "../client/format.ts";
import { ownMailboxes, type MailboxLabels } from "@otter/otter-web/extension-kit/mailboxes";
import type { MessageSummary } from "../client/types.ts";
import { cn } from "@otter/ui/lib/utils";

import { MessageBody } from "./message-body";
import { matchInlineImages } from "./message-images";
import { AttachmentList, type DownloadAttachment } from "./message-attachments";
import { conversationSegments, initiallyExpanded, isDraft, inTrash } from "./conversation";

type HeaderProps = {
  ref: React.RefCallback<HTMLButtonElement>;
  onClickCapture: React.MouseEventHandler<HTMLButtonElement>;
};

type ConversationRowsProps = {
  accountId: string;
  rows: MessageSummary[];
  selectedId?: string;
  showDates?: boolean;
  mailboxLabels?: MailboxLabels;
  onTrash?: (row: MessageSummary) => void;
  onDownload: DownloadAttachment;
  onQuoteText?: (text: string) => void;
  onComposeTo?: (email: string) => void;
  onSearchSender?: (email: string) => void;
};

export function ConversationRows({
  rows,
  selectedId,
  showDates = true,
  onTrash,
  ...props
}: ConversationRowsProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() =>
    initiallyExpanded(rows, selectedId),
  );
  const [fullIds, setFullIds] = useState<ReadonlySet<string>>(new Set());
  const [unfolded, setUnfolded] = useState(false);
  const reading = selectedId !== undefined;
  // Toggling replaces the header button. Keep keyboard focus on the same message.
  const focusId = useRef<string | null>(null);
  const headerProps = (id: string, hidden?: MessageSummary[]): HeaderProps => ({
    onClickCapture(event) {
      focusId.current = event.detail === 0 ? id : null;
    },
    ref(button) {
      if (button && (focusId.current === id || hidden?.some((row) => row.id === focusId.current))) {
        focusId.current = null;
        button.focus({ preventScroll: true });
      }
    },
  });
  const toggle = (id: string, full = false) => {
    if (full) setFullIds((ids) => new Set(ids).add(id));
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  return conversationSegments(rows, expanded, reading).map((segment) => {
    if (segment.kind === "day")
      return showDates ? (
        <DayDivider key={"d-" + segment.timestamp} timestamp={segment.timestamp} />
      ) : null;
    if (segment.kind === "open") {
      const row = segment.message;
      return (
        <ExpandedRow
          {...props}
          key={row.id}
          summary={row}
          headerProps={headerProps(row.id)}
          full={fullIds.has(row.id)}
          onCollapse={reading && rows.length === 1 ? undefined : () => toggle(row.id)}
          onTrash={onTrash && !inTrash(row) ? () => onTrash(row) : undefined}
        />
      );
    }
    const group = segment.messages;
    const fold = reading && !unfolded && group.length > 3;
    const visible = fold ? [group[0], group[group.length - 1]] : group;
    return (
      <div key={"c-" + group[0].id}>
        <div>
          {visible.map((row, index) => (
            <Fragment key={row.id}>
              {fold && index === 1 ? (
                <FoldRow
                  headerProps={headerProps(group[1].id, group.slice(1, -1))}
                  count={group.length - 2}
                  onUnfold={() => setUnfolded(true)}
                />
              ) : null}
              <CollapsedRow
                accountId={props.accountId}
                summary={row}
                headerProps={headerProps(row.id)}
                onExpand={(full) => toggle(row.id, full)}
              />
            </Fragment>
          ))}
        </div>
      </div>
    );
  });
}

function DayDivider({ timestamp }: { timestamp: number }) {
  return (
    <div className="flex justify-center px-6 pb-2 pt-6">
      <span className="text-xs text-muted-foreground">{formatDayLabel(timestamp)}</span>
    </div>
  );
}

function DraftTag() {
  return <span className="shrink-0 text-sm font-medium text-destructive-foreground">Draft</span>;
}

function MessageTime({ date, expanded }: { date: number; expanded?: boolean }) {
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
      <span title={formatFullDate(date)}>{formatTime(date)}</span>
      {expanded !== undefined ? (
        <span
          className="flex size-5 items-center justify-center rounded-full bg-foreground/5 group-hover/message:bg-foreground/10 group-hover/message:text-foreground group-focus-visible/message:ring-2 group-focus-visible/message:ring-focus-ring"
          title={expanded ? "Collapse message" : "Expand message"}
        >
          <Chevron
            className={cn("size-3.5", !expanded && "rtl:rotate-180")}
            strokeWidth={2.25}
            aria-hidden
          />
        </span>
      ) : null}
    </span>
  );
}

function CollapsedRow({
  accountId,
  headerProps,
  summary,
  onExpand,
}: {
  accountId: string;
  headerProps: HeaderProps;
  summary: MessageSummary;
  /** `full`: a note's message opens as itself, not as its note again. */
  onExpand: (full?: boolean) => void;
}) {
  const { note } = useExtensionMessageNote(accountId, summary, undefined);
  if (note)
    return (
      <NoteRow
        headerProps={headerProps}
        summary={summary}
        note={note}
        onOpen={() => onExpand(true)}
      />
    );
  return (
    <div className="relative px-3 py-px after:absolute after:inset-e-6 after:bottom-0 after:start-18 after:h-px after:bg-foreground/[0.07]">
      <button
        {...headerProps}
        type="button"
        onClick={() => onExpand()}
        aria-expanded={false}
        aria-label={`Expand message from ${senderLabel(summary.fromName, summary.fromEmail, accountId)} at ${formatTime(summary.date)}`}
        className="group/message flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none hover:bg-accent-surface/60"
      >
        <SenderAvatar
          name={summary.fromName}
          email={summary.fromEmail}
          accountId={accountId}
          size="sm"
          className="mx-1"
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline justify-between gap-3">
            <span className="flex min-w-0 items-baseline gap-1.5">
              {isDraft(summary) ? <DraftTag /> : null}
              <span
                className={cn(
                  "truncate text-sm",
                  summary.unread ? "font-medium text-foreground" : "text-foreground",
                )}
              >
                {senderLabel(summary.fromName, summary.fromEmail, accountId)}
              </span>
            </span>
            <MessageTime date={summary.date} expanded={false} />
          </span>
          <span className="truncate text-body text-muted-foreground">
            {decodeEntities(summary.snippet) || summary.subject}
          </span>
        </span>
      </button>
    </div>
  );
}

function NoteRow({
  headerProps,
  summary,
  note,
  onOpen,
}: {
  headerProps: HeaderProps;
  summary: MessageSummary;
  note: MessageNote;
  onOpen: () => void;
}) {
  return (
    <div className="px-3 py-px">
      <button
        {...headerProps}
        type="button"
        onClick={onOpen}
        aria-label="Show message"
        aria-expanded={false}
        className="group/message flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent-surface/60"
      >
        <span className="flex size-9 shrink-0 items-center justify-center">{note.icon}</span>
        <span className="min-w-0 flex-1 truncate">{note.text}</span>
        <MessageTime date={summary.date} expanded={false} />
      </button>
    </div>
  );
}

function FoldRow({
  headerProps,
  count,
  onUnfold,
}: {
  headerProps: HeaderProps;
  count: number;
  onUnfold: () => void;
}) {
  return (
    <div className="px-3 py-px">
      <button
        type="button"
        {...headerProps}
        onClick={onUnfold}
        className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <span className="flex size-9 shrink-0 items-center justify-center">
          <span className="flex size-7 items-center justify-center rounded-full border border-border/60 text-xs tabular-nums">
            {count}
          </span>
        </span>
        Show {count} more messages
      </button>
    </div>
  );
}

function ExpandedRow({
  accountId,
  headerProps,
  summary,
  full = false,
  onCollapse,
  onTrash,
  onDownload,
  onQuoteText,
  onComposeTo,
  onSearchSender,
  mailboxLabels,
}: {
  accountId: string;
  headerProps: HeaderProps;
  summary: MessageSummary;
  /** Opened from its note: shown in full. */
  full?: boolean;
  mailboxLabels?: MailboxLabels;
  onCollapse?: () => void;
  onTrash?: () => void;
  onDownload: DownloadAttachment;
  onQuoteText?: (text: string) => void;
  onComposeTo?: (email: string) => void;
  onSearchSender?: (email: string) => void;
}) {
  const detailQuery = useMessage(accountId, summary.id);
  const modifyMessage = useModifyMessage();
  const modifyMessageRef = useLatest(modifyMessage);
  const markedRead = useRef(false);
  const markReadDelayMs = useInterfaceSetting(MARK_READ_DELAY);

  // Keep the delay stable through incidental query refreshes while the user is browsing.
  useEffect(() => {
    if (markedRead.current || !summary.unread) return;
    const timer = setTimeout(() => {
      markedRead.current = true;
      modifyMessageRef.current.mutate({
        accountId,
        messageId: summary.id,
        removeLabelIds: ["UNREAD"],
      });
    }, markReadDelayMs);
    return () => clearTimeout(timer);
  }, [summary.unread, summary.id, accountId, markReadDelayMs, modifyMessageRef]);

  const detail = detailQuery.data;
  const inlineImages = useMemo(
    () => matchInlineImages(detail?.bodyHtml ?? null, detail?.attachments ?? []),
    [detail],
  );
  const body = useExtensionMessageBody(accountId, detail ?? undefined);
  const bodyLinks = useExtensionBodyLinks(summary.id, detail ?? undefined);
  const { note, pending } = useExtensionMessageNote(accountId, summary, detail ?? undefined);
  const [opened, setOpened] = useState(full);

  if (note && !opened) {
    return (
      <NoteRow
        headerProps={headerProps}
        summary={summary}
        note={note}
        onOpen={() => setOpened(true)}
      />
    );
  }
  const collapse = note ? () => setOpened(false) : onCollapse;
  const sender = senderLabel(summary.fromName, summary.fromEmail, accountId);
  const messageDetails = (
    <dl className="mt-3 grid select-text border-t border-foreground/10 pt-3 grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-body [overflow-wrap:anywhere]">
      <dt className="text-muted-foreground">From</dt>
      <dd dir="auto">{summary.fromEmail || sender}</dd>
      {summary.to ? (
        <>
          <dt className="text-muted-foreground">To</dt>
          <dd dir="auto">{summary.to}</dd>
        </>
      ) : null}
      {detail?.cc ? (
        <>
          <dt className="text-muted-foreground">Cc</dt>
          <dd dir="auto">{detail.cc}</dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">Date</dt>
      <dd>{formatFullDate(summary.date)}</dd>
    </dl>
  );
  const attachments =
    detail?.attachments.filter(
      (a) => ![...inlineImages.values()].includes(a) && !body.hiddenAttachmentIds.has(a.id),
    ) ?? [];

  return (
    <div className="group px-6 py-5">
      <div>
        {/* Header: avatar in the gutter, sender + time, recipients */}
        <div className="flex items-start gap-3">
          <SenderHoverCard
            name={summary.fromName}
            email={summary.fromEmail}
            accountId={accountId}
            onCompose={onComposeTo}
            onSearch={onSearchSender}
          >
            <SenderAvatar
              name={summary.fromName}
              email={summary.fromEmail}
              accountId={accountId}
              className="shrink-0"
            />
          </SenderHoverCard>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-1.5">
              {isDraft(summary) ? <DraftTag /> : null}
              <SenderHoverCard
                details={messageDetails}
                name={summary.fromName}
                email={summary.fromEmail}
                accountId={accountId}
                onCompose={onComposeTo}
                onSearch={onSearchSender}
              >
                <span className="truncate text-md font-semibold leading-snug text-foreground">
                  {sender}
                </span>
              </SenderHoverCard>
              <button
                {...headerProps}
                type="button"
                onClick={collapse}
                disabled={!collapse}
                className="group/message -my-1 -me-2 flex min-w-28 flex-1 items-center justify-between gap-3 rounded-lg py-1 pe-2 text-left outline-none enabled:cursor-pointer enabled:hover:bg-accent-surface/60"
                aria-expanded={collapse ? true : undefined}
                aria-label={
                  collapse
                    ? `Collapse message from ${sender} at ${formatTime(summary.date)}`
                    : undefined
                }
              >
                {summary.fromEmail && sender.toLowerCase() !== summary.fromEmail.toLowerCase() ? (
                  <span
                    className="min-w-0 select-text truncate text-xs text-muted-foreground"
                    dir="auto"
                  >
                    {summary.fromEmail}
                  </span>
                ) : (
                  <span />
                )}
                <MessageTime date={summary.date} expanded={collapse ? true : undefined} />
              </button>
            </div>
            <div className="flex min-w-0 items-center">
              <div className="min-w-0 truncate text-body text-muted-foreground">
                {summary.to ? (
                  <>
                    to{" "}
                    <RecipientList
                      messageDetails={messageDetails}
                      list={summary.to}
                      accountId={accountId}
                      mailboxLabels={mailboxLabels}
                      onComposeTo={onComposeTo}
                      onSearchSender={onSearchSender}
                    />
                  </>
                ) : null}
                {detail?.cc ? (
                  <>
                    {summary.to ? " · cc " : "cc "}
                    <RecipientList
                      messageDetails={messageDetails}
                      list={detail.cc}
                      accountId={accountId}
                      mailboxLabels={mailboxLabels}
                      onComposeTo={onComposeTo}
                      onSearchSender={onSearchSender}
                    />
                  </>
                ) : null}
              </div>
              <span className="flex-1" />
              <UnsubscribeLink
                accountId={accountId}
                messageId={summary.id}
                senderName={summary.fromName}
                senderEmail={summary.fromEmail}
              />
            </div>
          </div>
        </div>

        {/* The body takes the row's full width, not indented under the avatar. */}
        <div className="mt-4 select-text">
          {detailQuery.isLoading || pending ? (
            <p className="animate-skeleton text-sm leading-6 text-muted-foreground">
              {summary.snippet}
            </p>
          ) : detail ? (
            <>
              {body.banner}
              <ExtensionMessageCards
                accountId={accountId}
                summary={summary}
                detail={detail}
                onTrash={onTrash}
              />
              <MessageBody
                bodyLinks={bodyLinks}
                bodyHtml={body.bodyHtml}
                bodyText={body.bodyText}
                inlineImages={
                  inlineImages.size > 0
                    ? { accountId, messageId: summary.id, byCid: inlineImages }
                    : undefined
                }
                onQuoteText={onQuoteText}
                quietWhenEmpty={detail.attachments.length > 0}
              />
              {/* Images already shown in the body aren't repeated as tiles. */}
              <AttachmentList
                accountId={accountId}
                messageId={summary.id}
                attachments={attachments}
                onDownload={onDownload}
              />
            </>
          ) : (
            <span className="text-sm text-muted-foreground">
              {detail === null ? "This message was deleted." : "Could not load this message."}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function RecipientList({
  messageDetails,
  list,
  accountId,
  mailboxLabels,
  onComposeTo,
  onSearchSender,
}: {
  messageDetails: React.ReactNode;
  list: string;
  accountId: string;
  mailboxLabels?: MailboxLabels;
  onComposeTo?: (email: string) => void;
  onSearchSender?: (email: string) => void;
}) {
  const people = splitAddressList(list).map(parseAddressEntry);
  const accounts = useAccounts().data;
  const mailboxes = useMemo(
    () => (mailboxLabels ? ownMailboxes(accounts ?? [], accountId, mailboxLabels) : null),
    [accounts, accountId, mailboxLabels],
  );
  return (
    <>
      {withOccurrenceKeys(people, (person) => person.email).map(({ item: p, index: i, key }) => {
        const shown = p.name || p.email;
        const mailbox = mailboxes?.get(p.email.toLowerCase());
        return (
          <span key={key}>
            {i > 0 ? ", " : null}
            <SenderHoverCard
              details={messageDetails}
              name={p.name}
              email={p.email}
              accountId={accountId}
              onCompose={onComposeTo}
              onSearch={onSearchSender}
            >
              {shown}
            </SenderHoverCard>
            {mailbox && mailbox.toLowerCase() !== shown.toLowerCase() ? (
              <span className="ms-1.5">&lt;{mailbox}&gt;</span>
            ) : null}
          </span>
        );
      })}
    </>
  );
}
