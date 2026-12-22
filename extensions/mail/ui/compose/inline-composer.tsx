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
import type { MailAccount, MessageSummary } from "../../client/types.ts";
import { Button } from "@otter/ui/components/button";
import { useComposer } from "./use-composer";
import { RecipientFields } from "./recipient-fields";
import { useComposeFields, type ComposeFields } from "./use-compose-fields";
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

const MODES: Record<
  InlineMode,
  {
    label: string;
    Icon: typeof ReplyIcon;
    subjectPrefix: "Re" | "Fwd";
    placeholder: (firstName: string) => string;
    recipients: (source: MessageSummary, ownAddresses: string[]) => { to: string; cc?: string };
  }
> = {
  reply: {
    label: "Reply",
    Icon: ReplyIcon,
    subjectPrefix: "Re",
    placeholder: (firstName) => `Reply to ${firstName || "thread"}…`,
    recipients: computeReply,
  },
  replyAll: {
    label: "Reply all",
    Icon: ReplyAllIcon,
    subjectPrefix: "Re",
    placeholder: () => "Reply to everyone…",
    recipients: computeReplyAll,
  },
  forward: {
    label: "Forward",
    Icon: ForwardIcon,
    subjectPrefix: "Fwd",
    placeholder: () => "Add a note (optional)…",
    recipients: () => ({ to: "" }),
  },
};

function ModeSwitcher({
  mode,
  onChange,
}: {
  mode: InlineMode;
  onChange: (mode: InlineMode) => void;
}) {
  const { label, Icon } = MODES[mode];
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
        {label}
        <ChevronDownIcon className="size-3.5 text-faint-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {(Object.keys(MODES) as InlineMode[]).map((m) => {
          const { label, Icon: ItemIcon } = MODES[m];
          return (
            <DropdownMenuItem key={m} icon={<ItemIcon />} onClick={() => onChange(m)}>
              {label}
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

function useAnsweredMessage(accountId: string, summary: MessageSummary) {
  const query = useMessage(accountId, summary.id);
  const detail = query.data;
  const missing = !detail && (query.isError || detail === null);
  const retry = () => {
    void query.refetch();
  };
  return { summary, detail, missing, retry: missing ? retry : undefined };
}

type AnsweredMessage = ReturnType<typeof useAnsweredMessage>;

function defaultSendingAddress(
  account: MailAccount | undefined,
  ownAddresses: string[],
  aliasAddress: string | undefined,
  { summary, detail, missing }: AnsweredMessage,
) {
  if (!account) return undefined;
  if (ownAddresses.length === 1) return account.email;
  if (detail) return replyAddress(account, detail, aliasAddress);
  const summarySuffices = missing || ownAddress(account, aliasAddress);
  return summarySuffices ? replyAddress(account, summary, aliasAddress) : undefined;
}

function useSender(
  account: MailAccount | undefined,
  { pickedAddress, setPickedAddress }: ComposeFields,
  defaultAddress: string | undefined,
) {
  useEffect(() => {
    if (pickedAddress || !defaultAddress) return;
    setPickedAddress(defaultAddress, "seed");
  }, [pickedAddress, defaultAddress, setPickedAddress]);
  if (!account || !(pickedAddress || defaultAddress)) return undefined;
  return chosenAddress(account, pickedAddress, defaultAddress ?? account.email);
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
  const [mode, setMode] = useState(initialMode);
  const [requested, request] = useState(initialMode);
  if (initialMode !== requested) {
    request(initialMode);
    setMode(initialMode);
  }
  const forwarding = mode === "forward";
  const { label, subjectPrefix, placeholder } = MODES[mode];
  const form = useComposeFields();
  const {
    recipients: { to, cc, bcc },
    text,
    toRef,
    editorRef,
    suggest,
  } = form;
  const [fieldsOpen, setFieldsOpen] = useState(forwarding);
  const account = useAccounts().data?.find((a) => a.id === accountId);
  const ownAddresses = useMemo(() => (account ? addressesOf(account) : []), [account]);
  const answered = useAnsweredMessage(accountId, lastMessage);
  const { detail, missing, retry } = answered;
  const sender = useSender(
    account,
    form,
    defaultSendingAddress(account, ownAddresses, alias?.alias.address, answered),
  );
  const needsAttention = !!bcc || !!sender?.unavailable || missing;
  const showFields = forwarding || fieldsOpen || needsAttention;
  const previousMode = useRef(mode);
  useEffect(() => {
    const defaults = MODES[mode].recipients(detail ?? lastMessage, ownAddresses);
    suggest(defaults, previousMode.current !== mode);
    previousMode.current = mode;
  }, [mode, lastMessage, detail, ownAddresses, suggest]);

  const attachments = useComposeFiles(
    forwarding ? { accountId, message: detail, retryMessage: retry } : undefined,
  );
  useEffect(() => {
    if (mode === "forward") toRef.current?.focus();
    else editorRef.current?.focus();
  }, [mode, toRef, editorRef]);

  const subject = prefixSubject(subjectPrefix, baseSubject);
  const detached = useDetached();
  const composer = useComposer({
    accountId,
    fields: form,
    sender,
    attachments,
    onClose,
    origin: forwarding
      ? { kind: "forward", subject, quote: () => forwardBlock(detail ?? lastMessage, htmlToText) }
      : {
          kind: "reply",
          subject,
          threadId,
          replyTo: lastMessage.id,
          ready: !!detail || (missing && form.toEdited),
          retry,
        },
  });
  const { draft } = composer;
  const [firstName] = (lastMessage.fromName || lastMessage.fromEmail).split(" ");

  return (
    <ThreadComposer {...attachments.dropProps}>
      <ComposeDropOverlay visible={attachments.isDragging} />
      <ComposerCard onSend={() => void composer.send()}>
        <div className="flex min-h-11 items-center gap-workspace px-3 pt-1.5">
          <ModeSwitcher mode={mode} onChange={setMode} />
          {showFields ? (
            <span className="flex-1" />
          ) : (
            <RecipientSummary
              addresses={[...splitAddressList(to), ...splitAddressList(cc)]}
              from={sender?.address}
              onClick={() => setFieldsOpen(true)}
            />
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
            <FromField account={account} sender={sender} onChange={form.setPickedAddress} />
            <RecipientFields fields={form} />
          </>
        ) : null}
        <Suspense fallback={null}>
          <RichTextArea
            toolbarTarget={composer.toolbarTarget}
            ref={editorRef}
            placeholder={placeholder(firstName)}
            ariaLabel={label}
            onBodyChange={form.setBody}
            minHeightClass="min-h-[120px]"
            maxHeightClass={detached ? "max-h-none" : "max-h-[45vh]"}
            signatureHTML={account ? signatureFor(account, sender?.address) : undefined}
          />
        </Suspense>
        <AttachmentChips attachments={attachments.files} onRemove={attachments.remove} />
        <MessageFooter composer={composer} attachments={attachments} accountId={accountId} />
      </ComposerCard>
    </ThreadComposer>
  );
}

function RecipientSummary({
  addresses,
  from,
  onClick,
}: {
  addresses: string[];
  from?: string;
  onClick: () => void;
}) {
  const names = addresses.map((entry) => {
    const { name, email } = parseAddressEntry(entry);
    return (name || email).split(" ")[0];
  });
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 flex-1 cursor-pointer truncate rounded-pill px-2 py-1 text-left text-body text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      {names.length > 0 ? (
        <>
          to <span className="text-foreground">{names.slice(0, 3).join(", ")}</span>
          {names.length > 3 ? ` +${names.length - 3}` : ""}
        </>
      ) : (
        "Add recipients"
      )}
      {from ? <> · from {from}</> : null}
    </button>
  );
}

function FromField({
  account,
  sender,
  onChange,
}: {
  account: MailAccount | undefined;
  sender: ReturnType<typeof useSender>;
  onChange: (address: string) => void;
}) {
  if (!account || !sender?.address) return null;
  return (
    <ComposerField label="From">
      <Suspense fallback={null}>
        <FromPicker
          accounts={[account]}
          value={account}
          address={sender.address}
          unavailable={sender.unavailable}
          onChange={(_, address) => onChange(address)}
        />
      </Suspense>
    </ComposerField>
  );
}
