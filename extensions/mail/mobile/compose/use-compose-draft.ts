import { mailApi } from "../../client/api.ts";
import { attachmentSignature, loadMessageAttachments } from "../../client/compose-attachments.ts";
import { addressesOf, chosenAddress } from "../../client/send-from.ts";
import type { ComposeAttachment, MailAccount, MessageDetail } from "../../client/types.ts";
import { draftStatus } from "../../client/drafts.ts";
import { useDraftAutosave } from "../../client/use-draft-autosave.ts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { DraftFields, RecoveryDraft } from "../draft-recovery.ts";
import type { Mailbox } from "../mailboxes.ts";
import {
  composePayload,
  fieldsOf,
  type initialMessage,
  readyToSend,
  replaceSignature,
  signature,
} from "./compose-model.ts";

export type ComposeDraft = ReturnType<typeof initialMessage> & {
  owner: string;
  mailbox: Mailbox;
  mode?: RecoveryDraft["mode"];
  restored?: RecoveryDraft;
  source: MessageDetail | null;
  serverDraft?: Awaited<ReturnType<typeof mailApi.getDraftForMessage>>;
  files: ComposeAttachment[];
};

function editSignal(
  sender: ComposeDraft["sender"],
  fields: DraftFields,
  files: ComposeAttachment[],
) {
  return JSON.stringify([sender, fields, attachmentSignature(files)]);
}

function resolveSender(mailboxes: Mailbox[], sender: ComposeDraft["sender"]) {
  const fromAccount = mailboxes.find(({ account }) => account.id === sender.id)?.account;
  const from = fromAccount
    ? chosenAddress(fromAccount, sender.address, fromAccount.email)
    : { address: sender.address, unavailable: true };
  return { fromAccount, from };
}

function sendingAccounts(mailboxes: Mailbox[]): MailAccount[] {
  const byId = new Map(
    mailboxes
      .filter(({ enabled, account }) => enabled && !account.signedOut)
      .map(({ account }) => [account.id, account]),
  );
  return [...byId.values()];
}

function useSavedDraft({ mailbox, restored, editing, source, serverDraft }: ComposeDraft) {
  const original = mailbox.account;
  const anchor = restored?.anchor;
  const legacyMessageId = anchor?.draftId ? null : anchor?.messageId;
  const legacyDraft = useQuery({
    queryKey: ["gmail:legacyDraft", original.id, legacyMessageId],
    enabled: Boolean(legacyMessageId && !original.signedOut),
    queryFn: () => mailApi.getDraftForMessage(original.id, legacyMessageId!),
  });
  const providerDraft = legacyDraft.data ?? serverDraft;
  const edited = editing ? source : null;
  return {
    needsLegacyDraft: Boolean(legacyMessageId && !legacyDraft.data),
    retryLegacy: legacyDraft.refetch,
    initial: {
      initialDraftId: anchor?.draftId ?? providerDraft?.draftId,
      initialGone: !!providerDraft && (!providerDraft.draftId || providerDraft.gone),
      initialMessageId: anchor?.messageId ?? edited?.id,
      initialRevision: anchor?.revision ?? edited?.draftRevision,
      initialSessionKey: anchor?.sessionKey,
      initialDirty: Boolean(restored),
    },
  };
}

export function useComposeDraft(initial: ComposeDraft, mailboxes: Mailbox[]) {
  const { restored, editing, replying, threadId } = initial;
  const [sender, setSender] = useState(initial.sender);
  const [fields, setFields] = useState(initial.fields);
  const [files, setFiles] = useState(initial.files);
  const [remoteHtml, setRemoteHtml] = useState({ text: initial.fields.body, html: initial.html });
  const { fromAccount, from } = resolveSender(mailboxes, sender);
  const payload = composePayload(from.address, fields, remoteHtml, files);
  const signal = editSignal(sender, fields, files);
  const [cleanSignal, setCleanSignal] = useState(restored ? null : signal);
  const dirty = cleanSignal !== signal;
  const { needsLegacyDraft, retryLegacy, initial: savedDraft } = useSavedDraft(initial);
  const draft = useDraftAutosave({
    accountId: sender.id,
    threadId,
    signal,
    getPayload: () => payload,
    enabled: !needsLegacyDraft,
    ...savedDraft,
    autosave: false,
    onRemoteChange: async (next) => {
      const nextFiles = await loadMessageAttachments(sender.id, next.id, next.attachments);
      const nextFields = fieldsOf(next);
      const nextSender = { id: sender.id, address: next.fromEmail };
      return () => {
        setCleanSignal(editSignal(nextSender, nextFields, nextFiles));
        setSender(nextSender);
        setFields(nextFields);
        setRemoteHtml({ text: nextFields.body, html: next.bodyHtml });
        setFiles(nextFiles);
      };
    },
  });
  const senderIsFixed = editing || replying;
  const ownAccount = fromAccount ? [fromAccount] : [];
  const senderChoices = (senderIsFixed ? ownAccount : sendingAccounts(mailboxes)).flatMap(
    (account) => addressesOf(account).map((address) => ({ account, address })),
  );
  const senderCanSend = !!fromAccount && !fromAccount.signedOut && !from.unavailable;
  const draftIsCurrent = draft.identity.ready && !draft.remote && !needsLegacyDraft;

  function chooseSender(account: MailAccount, address: string) {
    if (!editing) {
      const prior = fromAccount ? signature(fromAccount, from.address) : "";
      const next = signature(account, address);
      setFields((current) => ({
        ...current,
        body: replaceSignature(current.body, prior, next, initial.quote),
      }));
    }
    setSender({ id: account.id, address });
  }

  return {
    sender,
    from,
    fromAccount,
    senderChoices,
    chooseSender,
    fields,
    update: (patch: Partial<DraftFields>) => setFields((current) => ({ ...current, ...patch })),
    files,
    setFiles,
    payload,
    signal,
    dirty,
    draft,
    canSend: senderCanSend && draftIsCurrent && readyToSend(payload),
    status: draftStatus(draft),
    needsLegacyDraft,
    retryLegacy,
    anchor: () => (needsLegacyDraft && restored ? restored.anchor : draft.anchor(sender.id)),
  };
}
