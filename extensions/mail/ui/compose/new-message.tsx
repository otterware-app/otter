import { useEffect, useState } from "react";
import { signatureFor } from "../../client/alias-mailboxes.ts";
import type { MailAccount } from "../../client/types.ts";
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
import { ComposerField, ComposerCard, ComposeDocument } from "./composer-layout";
import { RichTextArea } from "@otter/otter-web/extension-kit/editor/rich-text";
import { textToHtml } from "@otter/otter-web/extension-kit/editor/text-to-html";

export function NewMessageView({
  accounts,
  defaultAccountId,
  defaultAddress,
  onClose,
  prefill,
}: {
  accounts: MailAccount[];
  defaultAccountId: string;
  defaultAddress?: string;
  onClose: () => void;
  prefill?: { to?: string; cc?: string; subject?: string; body?: string };
}) {
  const [fromId, setFromId] = useState(defaultAccountId);
  const form = useComposeFields({ ...prefill, from: defaultAddress });
  const {
    editorRef,
    setBody,
    pickedAddress,
    toRef,
    recipients: { to, cc, bcc },
    subject,
    text,
  } = form;
  const attachments = useComposeFiles();
  const fromAccount = accounts.find((a) => a.id === fromId);
  const sender = fromAccount
    ? chosenAddress(fromAccount, pickedAddress, fromAccount.email)
    : undefined;
  const fromAddress = sender?.address;
  const pickFrom = (accountId: string, address: string) => {
    setFromId(accountId);
    form.setPickedAddress(address);
  };

  const composer = useComposer({
    origin: { kind: "new" },
    accountId: fromAccount?.id,
    fields: form,
    sender,
    attachments,
    onClose,
  });
  const { draft } = composer;
  const changed = !fromAccount || draft.identity.mailboxChanged;
  useEffect(() => {
    toRef.current?.focus();
  }, [toRef]);

  return (
    <div
      className="relative flex h-full min-w-0 flex-col"
      {...(changed ? {} : attachments.dropProps)}
    >
      <ComposeDropOverlay visible={!changed && attachments.isDragging} />
      <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4">
        <div className="min-w-0 flex-1 truncate text-sm text-muted-foreground">New message</div>
        <HintTooltip label={changed ? "Close" : "Close (keeps the draft)"} hint="Esc" side="bottom">
          <IconButton label="Close" onClick={onClose}>
            <XIcon className="size-4" />
          </IconButton>
        </HintTooltip>
      </div>

      {changed && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          The mailbox changed. Reconnect the original mailbox to continue editing.
        </p>
      )}
      <ComposerCard
        onSend={() => void composer.send()}
        variant="plain"
        className={changed ? "hidden" : "min-h-0 flex-1"}
      >
        <ComposeDocument
          fields={
            <>
              <DraftRemoteBanner
                remote={draft.remote}
                mine={{ to, cc, bcc, subject, body: text }}
                onTakeTheirs={draft.takeTheirs}
                onKeepMine={draft.keepMine}
                onSaveAsNew={draft.saveAsNew}
              />
              {(accounts.flatMap(addressesOf).length > 1 || sender?.unavailable) &&
              fromAccount &&
              fromAddress ? (
                <ComposerField label="From">
                  <FromPicker
                    accounts={accounts}
                    value={fromAccount}
                    address={fromAddress}
                    unavailable={sender?.unavailable}
                    onChange={pickFrom}
                  />
                </ComposerField>
              ) : null}
              <RecipientFields fields={form} showSubject />
            </>
          }
          editor={
            <RichTextArea
              toolbarTarget={composer.toolbarTarget}
              ref={editorRef}
              placeholder="Write your message…"
              ariaLabel="Message"
              onBodyChange={setBody}
              minHeightClass="min-h-[40vh]"
              maxHeightClass="max-h-none"
              initialHTML={prefill?.body ? textToHtml(prefill.body) : undefined}
              signatureHTML={fromAccount ? signatureFor(fromAccount, fromAddress) : undefined}
            />
          }
          attachments={
            <AttachmentChips attachments={attachments.files} onRemove={attachments.remove} />
          }
          footer={
            <MessageFooter
              composer={composer}
              attachments={attachments}
              accountId={fromAccount?.id}
            />
          }
        />
      </ComposerCard>
    </div>
  );
}
