import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT, useSendMessage } from "../../client/hooks.ts";
import {
  attachmentSignature,
  autosaveDelayMs,
  loadMessageAttachments,
} from "../../client/compose-attachments.ts";
import { useDraftAutosave } from "../../client/use-draft-autosave.ts";
import type { ComposeFields } from "./use-compose-fields";
import type { ComposeFiles } from "./use-compose-files";
import { hasRecipient, messageContent } from "./message";
import { isOverlayOpen } from "@otter/otter-web/extension-kit/keybindings/targets";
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
  useCloseOnEscape(onClose);
  const client = useQueryClient();
  const saved = origin.kind === "draft" ? origin : null;
  const inline = origin.kind === "reply" || origin.kind === "forward";
  const { to, cc, bcc } = fields.recipients;
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [restored, setRestored] = useState(false);
  const subject = inline && !restored ? origin.subject : fields.subject;
  const ready = !("ready" in origin) || origin.ready;
  const retry = "retry" in origin ? origin.retry : undefined;
  const { text, editorRef } = fields;
  const message = { to, cc, bcc, subject, text, from: sender?.address };
  const { files } = attachments;
  const threadId = origin.kind === "reply" ? origin.threadId : saved?.threadId;
  const content = (included = files ?? []) =>
    messageContent(
      { ...message, html: fields.html },
      editorRef.current,
      included,
      origin.kind === "forward" && !restored ? origin.quote() : "",
    );
  const draft = useDraftAutosave({
    accountId: accountId ?? null,
    threadId,
    enabled: ready,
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
            files: files && attachmentSignature(files),
          })
        : "",
    getPayload: (closing) => {
      if (inline && !sender && !closing) return null;
      if (!files) {
        if (!closing) return null;
        const textOnly = () => ({ withoutAttachments: content([]) });
        return attachments.finishDownload()?.then(content, textOnly) ?? textOnly();
      }
      if (origin.kind === "reply" && !text.trim() && !files.length) return null;
      if (
        origin.kind === "new" &&
        !files.length &&
        ![to, cc, bcc, subject, text].some((value) => value.trim())
      )
        return null;
      const payload = content();
      // The summary's From may differ from Reply-To. Only keep addresses the user entered.
      if (origin.kind === "reply" && !origin.ready) {
        if (!fields.toEdited) payload.to = "";
        if (!fields.recipients.ccEdited) payload.cc = undefined;
      }
      return payload;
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
    draft.identity.ready &&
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
        sendWithUndo({
          subject: payload.subject,
          mailbox: submission.principal
            ? { client, id: accountId, principal: submission.principal }
            : undefined,
          send: () => delivery.mutateAsync(submission),
          savedDraft: draft.savedDraft,
        });
        saved?.prune();
        onClose();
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
      return;
    }
    onClose();
  };

  const discard = () => {
    if (!draft.identity.ready || !ready || accepted.current) return;
    if (accountId && !draft.identity.current(accountId)) return;
    accepted.current = true;
    void draft.finalize({ deleteDraft: true });
    saved?.prune();
    onClose();
  };
  return { draft, canSend, send, discard, ready, retry, sending, toolbarTarget, setToolbarTarget };
}

function useCloseOnEscape(close: () => void) {
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || isOverlayOpen())
        return;
      if (
        event.target instanceof Element &&
        event.target.closest('[data-ac-open="true"], [data-keybinding-capture]')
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
