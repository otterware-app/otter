import { useEffect, useRef, useState } from "react";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT, useSendMessage } from "@otter/client/mail/hooks";
import {
  attachmentSignature,
  autosaveDelayMs,
  loadMessageAttachments,
} from "@otter/client/mail/compose-attachments";
import { useDraftAutosave } from "@otter/client/mail/use-draft-autosave";
import type { ComposeFields } from "./use-compose-fields";
import type { ComposeFiles } from "./use-compose-files";
import { hasRecipient, messageContent } from "./message";
import { sendWithUndo } from "./undo-send";

type Origin =
  | { kind: "new" }
  | {
      kind: "reply";
      subject: string;
      threadId: string;
      replyTo: string;
      ready: boolean;
      retry?: () => void;
    }
  | { kind: "forward"; subject: string; quote: () => string }
  | {
      kind: "draft";
      ready: boolean;
      retry?: () => void;
      draftId?: string | null;
      messageId: string;
      revision?: string;
      gone?: boolean;
      threadId?: string;
      replyTo?: string;
      prune: () => void;
    };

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
  const saved = origin.kind === "draft" ? origin : null;
  const inline = origin.kind === "reply" || origin.kind === "forward";
  const { to, cc, bcc } = fields.recipients;
  const [restored, setRestored] = useState(false);
  const subject = inline && !restored ? origin.subject : fields.subject;
  const ready = !("ready" in origin) || origin.ready;
  const retry = "retry" in origin ? origin.retry : undefined;
  const { text, editorRef } = fields;
  const message = { to, cc, bcc, subject, text, from: sender?.address };
  const { files } = attachments;
  const threadId = origin.kind === "reply" ? origin.threadId : saved?.threadId;
  const content = () =>
    messageContent(
      message,
      editorRef.current,
      files ?? [],
      origin.kind === "forward" && !restored ? origin.quote() : "",
    );
  const draft = useDraftAutosave({
    accountId: accountId ?? null,
    threadId,
    enabled: files !== null && ready,
    initialDraftId: saved?.draftId,
    initialMessageId: saved?.messageId,
    initialRevision: saved?.revision,
    initialGone: saved?.gone,
    delayMs: autosaveDelayMs(files),
    signal:
      fields.edits || attachments.edited
        ? JSON.stringify({
            accountId,
            ...message,
            edits: fields.edits,
            files: attachmentSignature(files),
          })
        : "",
    getPayload: () => {
      if (!files || (inline && !sender)) return null;
      if (origin.kind === "reply" && !text.trim() && !files.length) return null;
      if (
        origin.kind === "new" &&
        !files.length &&
        ![to, cc, bcc, subject, text].some((value) => value.trim())
      )
        return null;
      return content();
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
  const delivery = useSendMessage();
  const accepted = useRef(false);
  const [sending, setSending] = useState(false);
  const canSend =
    ready &&
    !draft.remote &&
    !sending &&
    !delivery.isPending &&
    !attachments.disabled &&
    !!accountId &&
    !!sender?.address &&
    !sender.unavailable &&
    hasRecipient(to) &&
    (origin.kind === "forward" || !!text.trim() || (!inline && !!subject.trim()));

  const send = async (scheduledAt?: number) => {
    if (!canSend || !accountId || !files || accepted.current) return;
    const replyTo = origin.kind === "reply" ? origin.replyTo : saved?.replyTo;
    const payload = {
      accountId,
      ...content(),
      subject: subject.trim() || "(no subject)",
      ...(replyTo && { threadId, replyToMessageId: replyTo }),
    };
    accepted.current = true;
    setSending(true);
    try {
      // Undo must reopen exactly what was approved. Capture its identity before closing.
      if (!(await draft.flush({ ensureDraft: true }))) {
        accepted.current = false;
        setSending(false);
        return;
      }
      const submission = { ...payload, ...draft.sending(accountId) };
      await draft.finalize();
      if (scheduledAt === undefined) {
        saved?.prune();
        onClose();
        sendWithUndo({
          subject: payload.subject,
          send: () => delivery.mutateAsync(submission),
          savedDraft: draft.savedDraft,
        });
        return;
      }
      const scheduled = await delivery.mutateAsync({ ...submission, scheduledAt });
      if (scheduled.status === "uncertain") toast.warning(MAY_HAVE_BEEN_SENT, { timeout: 0 });
      else toast.success("Send scheduled", { description: new Date(scheduledAt).toLocaleString() });
    } catch (error) {
      accepted.current = false;
      setSending(false);
      draft.reopen();
      if (scheduledAt !== undefined) throw error;
      toast.error(error instanceof Error ? error.message : "Couldn’t send the message.");
    }
    onClose();
  };

  const discard = () => {
    if (!ready || accepted.current) return;
    accepted.current = true;
    void draft.finalize({ deleteDraft: true });
    saved?.prune();
    onClose();
  };
  return { draft, canSend, send, discard, ready, retry, sending };
}

export function useCloseOnEscape(close: () => void) {
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [data-ac-open="true"], [data-keybinding-capture]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [close]);
}
