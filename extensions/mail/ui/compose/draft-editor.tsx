import { signatureFor } from "../../client/alias-mailboxes.ts";
import { ComposeControls, ComposeSlot, useDetached } from "./workspace";
import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccounts, usePruneDraft } from "../../client/hooks.ts";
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
import { chosenAddress } from "../../client/send-from.ts";
import { FromPicker } from "./from-picker";
import { useComposer } from "./use-composer";
import { ComposerField, ComposerCard, ComposeDocument, ThreadComposer } from "./composer-layout";
import { RichTextArea } from "@otter/otter-web/extension-kit/editor/rich-text";
import { textToHtml } from "@otter/otter-web/extension-kit/editor/text-to-html";

export function DraftEditor(props: Parameters<typeof Editor>[0]) {
  return (
    <ComposeSlot
      onClose={props.onDone}
      sourceId={JSON.stringify([props.accountId, props.detail.id])}
    >
      {(close) => <Editor {...props} onDone={close} />}
    </ComposeSlot>
  );
}

function Editor({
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
  const pruneDraft = usePruneDraft();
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
    queryFn: () => mailApi.getDraftForMessage(accountId, detail.id),
    staleTime: Infinity,
    retry: false,
  });

  const detached = useDetached();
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
      prune: () => pruneDraft(accountId, detail.id),
    },
  });
  const { draft } = composer;

  const inThread = conversation.length > 0;
  const fields = (
    <>
      {account && fromAddress ? (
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
      preserveSignature
      signatureHTML={account ? signatureFor(account, fromAddress) : undefined}
      minHeightClass={inThread && !detached ? "min-h-[140px]" : "min-h-[40vh]"}
      maxHeightClass={inThread && !detached ? "max-h-[45vh]" : "max-h-none"}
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
        {!detached && titleLeading}
        <div className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Draft</div>
        <ComposeControls composer={composer} />
        {!detached && titleTrailing ? (
          <span className="ml-1 flex items-center gap-1">{titleTrailing}</span>
        ) : null}
      </div>

      {inThread ? (
        <>
          <div
            hidden={detached}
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
