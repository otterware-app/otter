import { mailApi } from "@otter/client/mail/api";
import {
  attachmentSignature,
  loadMessageAttachments,
} from "@otter/client/mail/compose-attachments";
import { addressesOf, chosenAddress } from "@otter/client/mail/send-from";
import type { ComposeAttachment, MailAccount, MessageDetail } from "@otter/client/mail/types";
import { draftStatus } from "@otter/client/mail/drafts";
import { useDraftAutosave } from "@otter/client/mail/use-draft-autosave";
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

export function useComposeDraft(initial: ComposeDraft, mailboxes: Mailbox[]) {
  const { mailbox, restored, editing, replying, source, threadId } = initial;
  const original = mailbox.account;
  const [sender, setSender] = useState(initial.sender);
  const [fields, setFields] = useState(initial.fields);
  const [files, setFiles] = useState(initial.files);
  const [remoteHtml, setRemoteHtml] = useState({ text: initial.fields.body, html: initial.html });
  const fromAccount = mailboxes.find(({ account }) => account.id === sender.id)?.account;
  const from = fromAccount
    ? chosenAddress(fromAccount, sender.address, fromAccount.email)
    : { address: sender.address, unavailable: true };
  const payload = composePayload(from.address, fields, remoteHtml, files);
  const signal = editSignal(sender, fields, files);
  const [cleanSignal, setCleanSignal] = useState(restored ? null : signal);
  const dirty = cleanSignal !== signal;
  const previous = restored?.anchor;
  const legacyMessageId = previous?.draftId ? null : previous?.messageId;
  const legacyDraft = useQuery({
    queryKey: ["gmail:legacyDraft", original.id, legacyMessageId],
    enabled: Boolean(legacyMessageId && !original.signedOut),
    queryFn: () => mailApi.getDraftForMessage(original.id, legacyMessageId!, previous?.threadId),
  });
  const needsLegacyDraft = Boolean(legacyMessageId && !legacyDraft.data);
  const providerDraft = legacyDraft.data ?? initial.serverDraft;
  const draft = useDraftAutosave({
    accountId: sender.id,
    threadId,
    signal,
    getPayload: () => payload,
    enabled: !needsLegacyDraft,
    initialDraftId: previous?.draftId ?? providerDraft?.draftId,
    initialGone: !!providerDraft && (!providerDraft.draftId || providerDraft.gone),
    initialMessageId: previous?.messageId ?? (editing ? source?.id : undefined),
    initialRevision: previous?.revision ?? (editing ? source?.draftRevision : undefined),
    initialSessionKey: restored?.anchor.sessionKey,
    initialDirty: Boolean(restored),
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
  const senderChoices = (
    editing || replying
      ? fromAccount
        ? [fromAccount]
        : []
      : [
          ...new Map(
            mailboxes
              .filter(({ enabled, account }) => enabled && !account.signedOut)
              .map(({ account }) => [account.id, account]),
          ).values(),
        ]
  ).flatMap((account) => addressesOf(account).map((address) => ({ account, address })));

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
    canSend: Boolean(
      draft.identity.ready &&
      fromAccount &&
      !from.unavailable &&
      !fromAccount.signedOut &&
      !draft.remote &&
      !needsLegacyDraft &&
      readyToSend(payload),
    ),
    status: draftStatus(draft),
    needsLegacyDraft,
    retryLegacy: legacyDraft.refetch,
    anchor: () => (needsLegacyDraft && previous ? previous : draft.anchor(sender.id)),
  };
}
