import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccounts, usePruneThreadRows } from "../../client/hooks.ts";
import { mailApi } from "../../client/api.ts";
import type { MessageDetail, MessageSummary } from "../../client/types.ts";
import { ConversationRows } from "../conversation-rows";
import { useDownloadAttachment } from "../message-attachments";
import { isDraft } from "../conversation";
import { RecipientFields } from "./recipient-fields";
import { useComposeFields } from "./use-compose-fields";
import { useComposeFiles } from "./use-compose-files";
import { AttachmentChips, ComposeDropOverlay } from "./attachments";
import { MessageFooter } from "./message-footer";
import { DraftRemoteBanner } from "./draft-conflict";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { addressesOf, chosenAddress } from "../../client/send-from.ts";
import { IconButton } from "@otter/ui/components/button";
import { XIcon } from "lucide-react";
import { FromPicker } from "./from-picker";
import { useComposer } from "./use-composer";
import { ComposerField, ComposerCard, ComposeDocument, ThreadComposer } from "./composer-layout";
import { RichTextArea } from "@otter/otter-web/extension-kit/editor/rich-text";
import { textToHtml } from "@otter/otter-web/extension-kit/editor/text-to-html";

export function DraftEditor({
  accountId,
  detail,
  threadMessages,
  autoFocus = true,
  onDone,
  titleTrailing,
  titleLeading,
}: {
  accountId: string;
  detail: MessageDetail;
  threadMessages: MessageSummary[];
  autoFocus?: boolean;
  onDone: () => void;
  titleTrailing?: ReactNode;
  titleLeading?: ReactNode;
}) {
  const account = useAccounts().data?.find((a) => a.id === accountId);
  const form = useComposeFields({ ...detail, from: detail.fromEmail, body: detail.bodyText ?? "" });
  const {
    editorRef,
    setBody,
    pickedAddress,
    recipients: { to, cc, bcc },
    text,
    subject,
  } = form;
  const sender = account ? chosenAddress(account, pickedAddress, account.email) : undefined;
  const fromAddress = sender?.address;
  const fromUnavailable = !!sender?.unavailable;
  const pruneThreadRows = usePruneThreadRows();
  const handleDownloadAttachment = useDownloadAttachment(accountId);
  const conversation = threadMessages.filter((m) => !isDraft(m));
  const conversationRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = conversationRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const attachments = useComposeFiles({ accountId, message: detail });
  const draftIdQuery = useQuery({
    queryKey: ["gmail:draftId", accountId, detail.id],
    queryFn: () => mailApi.getDraftForMessage(accountId, detail.id, detail.threadId),
    staleTime: Infinity,
    retry: false,
  });

  const composer = useComposer({
    accountId,
    fields: form,
    sender,
    attachments,
    onClose: onDone,
    origin: {
      kind: "draft",
      ready: draftIdQuery.isSuccess,
      retry: draftIdQuery.isError
        ? () => {
            void draftIdQuery.refetch();
          }
        : undefined,
      draftId: draftIdQuery.data?.draftId ?? null,
      messageId: detail.id,
      revision: detail.draftRevision,
      gone: draftIdQuery.isSuccess && (!draftIdQuery.data.draftId || draftIdQuery.data.gone),
      threadId: detail.threadId || undefined,
      replyTo: conversation.at(-1)?.id,
      prune: () => pruneThreadRows(accountId, detail.threadId || detail.id),
    },
  });
  const { draft } = composer;

  const inThread = conversation.length > 0;
  const fields = (
    <>
      {account && fromAddress && (addressesOf(account).length > 1 || fromUnavailable) ? (
        <ComposerField label="From">
          <FromPicker
            accounts={[account]}
            value={account}
            address={fromAddress}
            unavailable={fromUnavailable}
            onChange={(_, address) => form.setPickedAddress(address)}
          />
        </ComposerField>
      ) : null}
      <RecipientFields fields={form} showSubject />
    </>
  );
  const banner = (
    <DraftRemoteBanner
      remote={draft.remote}
      mine={{ to, cc, bcc, subject, body: text }}
      onTakeTheirs={draft.takeTheirs}
      onKeepMine={draft.keepMine}
      onSaveAsNew={draft.saveAsNew}
    />
  );
  const editor = (
    <RichTextArea
      toolbarTarget={composer.toolbarTarget}
      ref={editorRef}
      placeholder="Write your message…"
      ariaLabel="Message"
      onBodyChange={setBody}
      autoFocus={autoFocus}
      minHeightClass={inThread ? "min-h-[140px]" : "min-h-[40vh]"}
      maxHeightClass={inThread ? "max-h-[45vh]" : "max-h-none"}
      initialHTML={detail.bodyHtml ?? (detail.bodyText ? textToHtml(detail.bodyText) : undefined)}
    />
  );
  const attachmentChips = (
    <AttachmentChips attachments={attachments.files} onRemove={attachments.remove} />
  );
  const footer = (
    <MessageFooter composer={composer} attachments={attachments} accountId={accountId} />
  );

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col" {...attachments.dropProps}>
      <ComposeDropOverlay visible={attachments.isDragging} />
      <div
        data-toolbar=""
        className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4"
      >
        {titleLeading}
        <div className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Draft</div>
        <HintTooltip label="Close (keeps the draft)" hint="Esc" side="bottom">
          <IconButton label="Close" onClick={onDone}>
            <XIcon className="size-4" />
          </IconButton>
        </HintTooltip>
        {titleTrailing ? (
          <span className="ml-1 flex items-center gap-1">{titleTrailing}</span>
        ) : null}
      </div>

      {inThread ? (
        <>
          <div
            ref={conversationRef}
            className="te-scroll min-h-0 flex-1 overflow-y-auto pb-[calc(var(--composer-height,0px)+0.5rem)] scroll-pb-(--composer-height)"
          >
            <ConversationRows
              rows={conversation}
              accountId={accountId}
              onDownload={handleDownloadAttachment}
            />
          </div>
          <ThreadComposer>
            <ComposerCard onSend={() => void composer.send()}>
              {banner}
              {fields}
              {editor}
              {attachmentChips}
              {footer}
            </ComposerCard>
          </ThreadComposer>
        </>
      ) : (
        <ComposerCard
          onSend={() => void composer.send()}
          variant="plain"
          className="min-h-0 flex-1"
        >
          <ComposeDocument
            fields={
              <>
                {banner}
                {fields}
              </>
            }
            editor={editor}
            attachments={attachmentChips}
            footer={footer}
          />
        </ComposerCard>
      )}
    </div>
  );
}
