import { signatureFor } from "../../client/alias-mailboxes.ts";
import { ComposeControls, ComposeSlot, useDetached } from "./workspace";
import { useEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccounts, usePruneDraft } from "../../client/hooks.ts";
import { mailApi } from "../../client/api.ts";
import type { MailAccount, MessageDetail, MessageSummary } from "../../client/types.ts";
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
    recipients: { to, cc, bcc },
    text,
    subject,
  } = form;
  const sender = account ? chosenAddress(account, form.pickedAddress, account.email) : undefined;
  const conversation = threadMessages.filter((m) => !isDraft(m));
  const inThread = conversation.length > 0;
  const conversationRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = conversationRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  const handleDownloadAttachment = useDownloadAttachment(accountId);
  const attachments = useComposeFiles({ accountId, message: detail });
  const origin = useDraftOrigin(accountId, detail, conversation.at(-1)?.id);
  const detached = useDetached();
  const composer = useComposer({
    accountId,
    fields: form,
    sender,
    attachments,
    onClose: onDone,
    origin,
  });
  const { draft } = composer;

  const banner = (
    <DraftRemoteBanner
      remote={draft.remote}
      mine={{ to, cc, bcc, subject, body: text }}
      onTakeTheirs={draft.takeTheirs}
      onKeepMine={draft.keepMine}
      onSaveAsNew={draft.saveAsNew}
    />
  );
  const fields = (
    <>
      <FromField account={account} sender={sender} onChange={form.setPickedAddress} />
      <RecipientFields fields={form} showSubject />
    </>
  );
  const editor = (
    <RichTextArea
      toolbarTarget={composer.toolbarTarget}
      ref={editorRef}
      placeholder="Write your message…"
      ariaLabel="Message"
      onBodyChange={form.setBody}
      autoFocus={autoFocus}
      preserveSignature
      signatureHTML={account ? signatureFor(account, sender?.address) : undefined}
      {...(inThread && !detached ? BELOW_CONVERSATION : WHOLE_PANE)}
      initialHTML={detail.bodyHtml ?? (detail.bodyText ? textToHtml(detail.bodyText) : undefined)}
    />
  );
  const attachmentChips = (
    <AttachmentChips attachments={attachments.files} onRemove={attachments.remove} />
  );
  const footer = (
    <MessageFooter composer={composer} attachments={attachments} accountId={accountId} />
  );
  const onSend = () => void composer.send();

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
            <ComposerCard onSend={onSend}>
              {banner}
              {fields}
              {editor}
              {attachmentChips}
              {footer}
            </ComposerCard>
          </ThreadComposer>
        </>
      ) : (
        <ComposerCard onSend={onSend} variant="plain" className="min-h-0 flex-1">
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

const BELOW_CONVERSATION = { minHeightClass: "min-h-[140px]", maxHeightClass: "max-h-[45vh]" };
const WHOLE_PANE = { minHeightClass: "min-h-[40vh]", maxHeightClass: "max-h-none" };

function useDraftOrigin(accountId: string, detail: MessageDetail, replyTo: string | undefined) {
  const pruneDraft = usePruneDraft();
  const { isSuccess, isError, data, refetch } = useQuery({
    queryKey: ["gmail:draftId", accountId, detail.id],
    queryFn: () => mailApi.getDraftForMessage(accountId, detail.id),
    staleTime: Infinity,
    retry: false,
  });
  const retry = () => {
    void refetch();
  };
  return {
    kind: "draft" as const,
    ready: isSuccess,
    retry: isError ? retry : undefined,
    draftId: data?.draftId ?? null,
    messageId: detail.id,
    revision: detail.draftRevision,
    gone: isSuccess && (!data.draftId || data.gone),
    threadId: detail.threadId || undefined,
    replyTo,
    prune: () => pruneDraft(accountId, detail.id),
  };
}

function FromField({
  account,
  sender,
  onChange,
}: {
  account: MailAccount | undefined;
  sender: ReturnType<typeof chosenAddress> | undefined;
  onChange: (address: string) => void;
}) {
  if (!account || !sender?.address) return null;
  return (
    <ComposerField label="From">
      <FromPicker
        accounts={[account]}
        value={account}
        address={sender.address}
        unavailable={sender.unavailable}
        onChange={(_, address) => onChange(address)}
      />
    </ComposerField>
  );
}
