import { useLocalDraft } from "./local-drafts";
import { useHandlers } from "@otter/client/use-latest";
import { Presentation } from "./workspace";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT, useSendMessage } from "../../client/hooks.ts";
import { autosaveDelayMs, loadMessageAttachments } from "../../client/compose-attachments.ts";
import { useDraftAutosave } from "../../client/use-draft-autosave.ts";
import type { ComposeFields } from "./use-compose-fields";
import type { ComposeFiles } from "./use-compose-files";
import {
  draftPointer,
  editSignal,
  hasSendableContent,
  hasUserContent,
  isAddressed,
  originDetails,
  windowPreview,
  windowTitle,
  withOnlyEnteredRecipients,
  type Origin,
} from "./composition";
import { messageContent } from "./message";
import { sendWithUndo } from "./undo-send";
import {
  isDocked,
  useCloseOnEscape,
  useFocusWhenDetached,
  useUndoableDiscard,
} from "./use-compose-window";

export function useComposer({
  origin,
  accountId,
  fields,
  sender,
  attachments,
  onClose,
}: {
  origin: Origin;
  accountId?: string;
  sender?: { address: string; unavailable: boolean };
  fields: ComposeFields;
  attachments: ComposeFiles;
  onClose: () => void;
}) {
  const view = useContext(Presentation);
  const mode = view?.mode;
  const client = useQueryClient();
  const { ready, retry, inlineSubject, threadId, replyTo, quote, saved } = originDetails(origin);
  const { to, cc, bcc } = fields.recipients;
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [restored, setRestored] = useState(false);
  const subject = restored ? fields.subject : (inlineSubject ?? fields.subject);
  const { text, editorRef } = fields;
  const message = { to, cc, bcc, subject, text, from: sender?.address };
  const { files } = attachments;
  const content = (included = files ?? []) =>
    messageContent(
      { ...message, html: fields.html },
      editorRef.current,
      included,
      restored ? "" : quote(),
    );
  const contentOnceDownloaded = () => {
    const textOnly = () => ({ withoutAttachments: content([]) });
    return attachments.finishDownload()?.then(content, textOnly) ?? textOnly();
  };
  const userContent = hasUserContent(origin, fields, attachments);
  const disposable = !saved && !userContent;
  const recovery = useLocalDraft();
  const draft = useDraftAutosave({
    recovery,
    accountId: accountId ?? null,
    threadId,
    enabled: ready && mode !== "discarding",
    detached: isDocked(mode),
    initialDirty: origin.kind === "new" && origin.prefilled,
    initialDraftId: saved?.draftId,
    initialMessageId: saved?.messageId,
    initialRevision: saved?.revision,
    initialGone: saved?.gone,
    delayMs: autosaveDelayMs(files),
    signal: editSignal(accountId, message, fields, attachments),
    getPayload: (closing) => {
      const awaitsSender = inlineSubject !== undefined && !sender;
      if (disposable || (awaitsSender && !closing)) return null;
      if (!files) return closing ? contentOnceDownloaded() : null;
      return origin.kind === "reply" && !origin.ready
        ? withOnlyEnteredRecipients(content(), fields)
        : content();
    },
    onRemoteChange: async (detail) => {
      if (!accountId) throw new Error("The mailbox is unavailable.");
      const restored = await loadMessageAttachments(accountId, detail.id, detail.attachments);
      return () => {
        setRestored(true);
        fields.replace(detail);
        attachments.replace(restored);
      };
    },
  });
  const settled = draft.identity.ready && ready && !draft.remote;
  const { hasServerDraft } = useWindowDescription({
    accountId,
    draft,
    saved,
    recoverable: userContent,
    title: windowTitle(message),
    preview: windowPreview(fields),
  });

  const delivery = useSendMessage();
  const accepted = useRef(false);
  const [sending, setSending] = useState(false);
  const idle = !sending && !delivery.isPending && !attachments.disabled;
  const canSend =
    settled &&
    idle &&
    isAddressed(accountId, sender, to) &&
    hasSendableContent(origin, fields, attachments, subject);

  const deliver = async (accountId: string, scheduledAt?: number) => {
    const message = {
      accountId,
      ...content(),
      subject: subject.trim() || "(no subject)",
      ...(replyTo && { threadId, replyToMessageId: replyTo }),
    };
    if (!(await draft.flush({ ensureDraft: true }))) return false;
    const submission = { ...message, ...draft.sending(accountId) };
    await draft.finalize();
    if (scheduledAt !== undefined) {
      const { status } = await delivery.mutateAsync({ ...submission, scheduledAt });
      announceScheduled(status, scheduledAt);
      return true;
    }
    const { principal } = submission;
    sendWithUndo({
      subject: message.subject,
      mailbox: principal ? { client, id: accountId, principal } : undefined,
      send: () => delivery.mutateAsync(submission),
      savedDraft: draft.savedDraft,
    });
    saved?.prune();
    return true;
  };
  const keepEditing = () => {
    accepted.current = false;
    setSending(false);
  };
  const send = async (scheduledAt?: number) => {
    if (!canSend || !accountId || !files || accepted.current) return;
    accepted.current = true;
    setSending(true);
    try {
      if (!(await deliver(accountId, scheduledAt))) return keepEditing();
    } catch (error) {
      keepEditing();
      draft.reopen();
      if (scheduledAt !== undefined) throw error;
      toast.error(error instanceof Error ? error.message : "Couldn’t send the message.");
      return;
    }
    onClose();
  };

  const mailboxReplaced = () => !!accountId && !draft.identity.current(accountId);
  const finishDiscard = () => {
    if (mailboxReplaced()) return;
    void draft.finalize({ deleteDraft: true });
    saved?.prune();
    onClose();
  };
  const discard = () => {
    if (!draft.identity.ready || !ready || accepted.current || mailboxReplaced()) return;
    accepted.current = true;
    if (view) view.show("discarding");
    else finishDiscard();
  };
  useUndoableDiscard(mode, {
    finishDiscard,
    restore: () => view?.show("floating"),
    settle: () => {
      accepted.current = false;
    },
  });
  useFocusWhenDetached(mode, editorRef);

  const isKept = () => draft.isLocal() || draft.isSaved();
  const closeEmpty = () => {
    const mayHaveDraft = hasServerDraft || draft.saveState === "saving";
    if (accountId && !mailboxReplaced() && !draft.remote && mayHaveDraft) return finishDiscard();
    recovery.clear();
    onClose();
  };
  const closeAfterSaving = async () => {
    if ((await draft.flush()) || isKept()) onClose();
    else if (mode === "minimized") view?.show("floating");
  };
  const close = () => {
    if (accepted.current) return;
    if (disposable) return closeEmpty();
    const canSave = settled && files;
    if (canSave && !isKept()) void closeAfterSaving();
    else onClose();
  };
  const present = (mode: "minimized" | "floating" | "expanded") => view?.show(mode);
  const stable = useHandlers({ close, flush: draft.flush });
  useLayoutEffect(() => {
    if (mode === "minimized") void stable.flush();
  }, [mode, stable]);
  const register = view?.registerClose;
  useEffect(() => register?.(stable.close), [register, stable]);
  useCloseOnEscape(close, mode);
  return {
    draft,
    canSend,
    send,
    discard,
    close,
    present,
    ready,
    retry,
    sending,
    toolbarTarget,
    setToolbarTarget,
    signature: fields.signature,
    from: sender?.address,
    setSignature: (html?: string) => editorRef.current?.setSignature?.(html),
  };
}

function announceScheduled(status: string, scheduledAt: number) {
  if (status === "uncertain") toast.warning(MAY_HAVE_BEEN_SENT, { timeout: 0 });
  else toast.success("Send scheduled", { description: new Date(scheduledAt).toLocaleString() });
}

function useWindowDescription({
  accountId,
  draft,
  saved,
  recoverable,
  title,
  preview,
}: {
  accountId?: string;
  draft: ReturnType<typeof useDraftAutosave>;
  saved: ReturnType<typeof originDetails>["saved"];
  recoverable: boolean;
  title: string;
  preview: string;
}) {
  const describe = useContext(Presentation)?.describe;
  const anchor = accountId ? draft.anchor(accountId) : null;
  const draftId = anchor?.draftId ?? saved?.draftId;
  const messageId = anchor?.messageId ?? saved?.messageId;
  const { principal, ready } = draft.identity;
  const sessionKey = recoverable && ready && !draft.remote ? anchor?.sessionKey : undefined;
  useLayoutEffect(() => {
    describe?.(
      title,
      draftPointer({ accountId, principal, draftId, messageId, sessionKey }),
      preview,
    );
  }, [describe, title, accountId, principal, draftId, messageId, sessionKey, preview]);
  return { hasServerDraft: !!draftId };
}
