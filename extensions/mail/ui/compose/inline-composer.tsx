import { ComposeControls, ComposeSlot, useDetached } from "./workspace";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, ForwardIcon, ReplyAllIcon, ReplyIcon } from "lucide-react";
import { useAccounts, useMessage } from "../../client/hooks.ts";
import { ComposerCard, ComposerField, ThreadComposer } from "./composer-layout";
import { htmlToText } from "../text";
import { parseAddressEntry, splitAddressList } from "../../client/address.ts";
import { computeReply, computeReplyAll, forwardBlock, prefixSubject } from "../../client/reply.ts";
import { addressesOf, chosenAddress, ownAddress, replyAddress } from "../../client/send-from.ts";
import { signatureFor, type AliasMailboxEntry } from "../../client/alias-mailboxes.ts";
import type { MessageSummary } from "../../client/types.ts";
import { Button } from "@otter/ui/components/button";
import { useComposer } from "./use-composer";
import { RecipientFields } from "./recipient-fields";
import { useComposeFields } from "./use-compose-fields";
import { useComposeFiles } from "./use-compose-files";
import { AttachmentChips, ComposeDropOverlay } from "./attachments";
import { MessageFooter } from "./message-footer";
import { DraftRemoteBanner } from "./draft-conflict";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";

const RichTextArea = lazy(() =>
  import("@otter/otter-web/extension-kit/editor/rich-text").then((m) => ({
    default: m.RichTextArea,
  })),
);
const FromPicker = lazy(() => import("./from-picker").then((m) => ({ default: m.FromPicker })));
export type InlineMode = "reply" | "replyAll" | "forward";

const INLINE_MODE_LABEL: Record<InlineMode, string> = {
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

const INLINE_MODE_ICON: Record<InlineMode, typeof ReplyIcon> = {
  reply: ReplyIcon,
  replyAll: ReplyAllIcon,
  forward: ForwardIcon,
};

function ModeSwitcher({
  mode,
  onChange,
}: {
  mode: InlineMode;
  onChange: (mode: InlineMode) => void;
}) {
  const Icon = INLINE_MODE_ICON[mode];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            aria-label="Reply mode"
            className="rounded-pill bg-foreground/5 px-3 text-body font-medium hover:bg-row-highlight data-popup-open:control-pressed"
          />
        }
      >
        <Icon className="size-3.5 text-muted-foreground" />
        {INLINE_MODE_LABEL[mode]}
        <ChevronDownIcon className="size-3.5 text-faint-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {(Object.keys(INLINE_MODE_LABEL) as InlineMode[]).map((m) => {
          const ItemIcon = INLINE_MODE_ICON[m];
          return (
            <DropdownMenuItem key={m} icon={<ItemIcon />} onClick={() => onChange(m)}>
              {INLINE_MODE_LABEL[m]}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function InlineComposer(props: Parameters<typeof Editor>[0]) {
  return (
    <ComposeSlot onClose={props.onClose}>
      {(close) => <Editor {...props} onClose={close} />}
    </ComposeSlot>
  );
}

function Editor({
  accountId,
  alias,
  mode: initialMode,
  lastMessage,
  baseSubject,
  threadId,
  onClose,
}: {
  accountId: string;
  alias?: AliasMailboxEntry;
  mode: InlineMode;
  lastMessage: MessageSummary;
  baseSubject: string;
  threadId: string;
  onClose: () => void;
}) {
  const [mode, onModeChange] = useState(initialMode);
  const [requested, request] = useState(initialMode);
  if (initialMode !== requested) {
    request(initialMode);
    onModeChange(initialMode);
  }
  const form = useComposeFields();
  const {
    setBody,
    pickedAddress,
    setPickedAddress,
    recipients: { to, cc, bcc },
    text,
    toRef,
    editorRef,
    suggest,
  } = form;
  const [fieldsOpen, setFieldsOpen] = useState(mode === "forward");
  const accountsQuery = useAccounts();
  const lastDetailQuery = useMessage(accountId, lastMessage.id);
  const lastDetail = lastDetailQuery.data;

  const account = accountsQuery.data?.find((a) => a.id === accountId);
  const ownAddresses = useMemo(() => (account ? addressesOf(account) : []), [account]);
  // With other addresses, the default needs the detail: the summary lacks Cc, where the address
  // contacted may be. If the detail can't load, the summary's To is the best guess.
  const aliasAddress = alias?.alias.address;
  const defaultAddress = !account
    ? undefined
    : ownAddresses.length === 1
      ? account.email
      : lastDetail
        ? replyAddress(account, lastDetail, aliasAddress)
        : lastDetailQuery.isError || lastDetail === null || ownAddress(account, aliasAddress)
          ? replyAddress(account, lastMessage, aliasAddress)
          : undefined;
  const sender =
    account && (pickedAddress || defaultAddress)
      ? chosenAddress(account, pickedAddress, defaultAddress ?? account.email)
      : undefined;
  const fromAddress = sender?.address;
  // The default, once known, is kept like a pick: an alias removed later is flagged, not swapped.
  useEffect(() => {
    if (pickedAddress || !defaultAddress) return;
    setPickedAddress(defaultAddress, "seed");
  }, [pickedAddress, defaultAddress, setPickedAddress]);
  const missingDetail = !lastDetail && (lastDetailQuery.isError || lastDetail === null);
  const showFields =
    mode === "forward" || fieldsOpen || !!bcc || !!sender?.unavailable || missingDetail;

  const previousMode = useRef(mode);
  useEffect(() => {
    const source = lastDetail ?? lastMessage;
    const defaults =
      mode === "forward"
        ? { to: "" }
        : mode === "reply"
          ? computeReply(source, ownAddresses)
          : computeReplyAll(source, ownAddresses);
    suggest(defaults, previousMode.current !== mode);
    previousMode.current = mode;
  }, [mode, lastMessage, lastDetail, ownAddresses, suggest]);

  const attachments = useComposeFiles(
    mode === "forward"
      ? {
          accountId,
          message: lastDetail,
          retryMessage: missingDetail
            ? () => {
                void lastDetailQuery.refetch();
              }
            : undefined,
        }
      : undefined,
  );
  useEffect(() => {
    if (mode === "forward") toRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode, toRef, editorRef]);

  const subject =
    mode === "forward" ? prefixSubject("Fwd", baseSubject) : prefixSubject("Re", baseSubject);

  const detached = useDetached();
  const composer = useComposer({
    accountId,
    fields: form,
    sender,
    attachments,
    onClose,
    origin:
      mode === "forward"
        ? {
            kind: "forward",
            subject,
            quote: () => forwardBlock(lastDetail ?? lastMessage, htmlToText),
          }
        : {
            kind: "reply",
            subject,
            threadId,
            replyTo: lastMessage.id,
            ready: !!lastDetail || (missingDetail && form.toEdited),
            retry: missingDetail
              ? () => {
                  void lastDetailQuery.refetch();
                }
              : undefined,
          },
  });
  const { draft } = composer;

  const senderFirstName = (lastMessage.fromName || lastMessage.fromEmail).split(" ")[0] || "thread";
  const placeholder =
    mode === "reply"
      ? `Reply to ${senderFirstName}…`
      : mode === "replyAll"
        ? "Reply to everyone…"
        : "Add a note (optional)…";

  const recipientSummary = [...splitAddressList(to), ...splitAddressList(cc)].map((entry) => {
    const { name, email } = parseAddressEntry(entry);
    return (name || email).split(" ")[0];
  });
  return (
    <ThreadComposer {...attachments.dropProps}>
      <ComposeDropOverlay visible={attachments.isDragging} />
      <ComposerCard onSend={() => void composer.send()}>
        <div className="flex min-h-11 items-center gap-workspace px-3 pt-1.5">
          <ModeSwitcher mode={mode} onChange={onModeChange} />
          {!showFields ? (
            <button
              type="button"
              onClick={() => setFieldsOpen(true)}
              className="min-w-0 flex-1 cursor-pointer truncate rounded-pill px-2 py-1 text-left text-body text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {recipientSummary.length > 0 ? (
                <>
                  to{" "}
                  <span className="text-foreground">{recipientSummary.slice(0, 3).join(", ")}</span>
                  {recipientSummary.length > 3 ? ` +${recipientSummary.length - 3}` : ""}
                </>
              ) : (
                "Add recipients"
              )}
              {fromAddress ? <> · from {fromAddress}</> : null}
            </button>
          ) : (
            <span className="flex-1" />
          )}
          <ComposeControls composer={composer} />
        </div>
        <DraftRemoteBanner
          remote={draft.remote}
          mine={{ to, cc, bcc, subject, body: text }}
          onTakeTheirs={draft.takeTheirs}
          onKeepMine={draft.keepMine}
          onSaveAsNew={draft.saveAsNew}
        />
        {showFields ? (
          <>
            {account && fromAddress ? (
              <ComposerField label="From">
                <Suspense fallback={null}>
                  <FromPicker
                    accounts={[account]}
                    value={account}
                    address={fromAddress}
                    unavailable={sender?.unavailable}
                    onChange={(_, address) => setPickedAddress(address)}
                  />
                </Suspense>
              </ComposerField>
            ) : null}
            <RecipientFields fields={form} />
          </>
        ) : null}
        <Suspense fallback={null}>
          <RichTextArea
            toolbarTarget={composer.toolbarTarget}
            ref={editorRef}
            placeholder={placeholder}
            ariaLabel={INLINE_MODE_LABEL[mode]}
            onBodyChange={setBody}
            minHeightClass="min-h-[120px]"
            maxHeightClass={detached ? "max-h-none" : "max-h-[45vh]"}
            signatureHTML={account ? signatureFor(account, fromAddress) : undefined}
          />
        </Suspense>
        <AttachmentChips attachments={attachments.files} onRemove={attachments.remove} />
        <MessageFooter composer={composer} attachments={attachments} accountId={accountId} />
      </ComposerCard>
    </ThreadComposer>
  );
}
