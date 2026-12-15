import { useLocalDraft } from "./local-drafts";
import { useHandlers } from "@otter/client/use-latest";
import { registerUndo, forgetUndo, type UndoAction } from "../../client/undo.ts";
import { Presentation } from "./workspace";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  | { kind: "new"; prefilled?: boolean }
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
  const view = useContext(Presentation);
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
  const authored = fields.authored ?? !!text.trim();
  const meaningful =
    authored ||
    (!!files?.length && (origin.kind !== "forward" || attachments.edited)) ||
    (origin.kind !== "reply" && [to, cc, bcc, fields.subject].some((v) => v.trim())) ||
    (origin.kind === "reply" &&
      ((fields.toEdited && !!to.trim()) ||
        (fields.recipients.ccEdited && !!cc.trim()) ||
        !!bcc.trim()));
  const recovery = useLocalDraft();
  const draft = useDraftAutosave({
    recovery,
    accountId: accountId ?? null,
    threadId,
    enabled: ready && view?.mode !== "discarding",
    detached: !!view && view.mode !== "attached" && view.mode !== "discarding",
    initialDirty: origin.kind === "new" && origin.prefilled,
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
      if (!meaningful && origin.kind !== "draft") return null;
      if (!files) {
        if (!closing) return null;
        const textOnly = () => ({ withoutAttachments: content([]) });
        return attachments.finishDownload()?.then(content, textOnly) ?? textOnly();
      }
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
  const describe = view?.describe;
  const anchor = accountId ? draft.anchor(accountId) : null;
  const draftId = anchor?.draftId ?? saved?.draftId;
  const messageId = anchor?.messageId ?? saved?.messageId;
  const principal = draft.identity.principal;
  const sessionKey =
    meaningful && draft.identity.ready && !draft.remote ? anchor?.sessionKey : undefined;
  const preview = (authored ? text.trim().split("\n", 1)[0] : to.trim())?.slice(0, 60);
  const title = subject.trim() || to.trim() || text.trim().slice(0, 40) || "New message";
  useLayoutEffect(() => {
    describe?.(
      title,
      accountId && draftId && messageId
        ? { accountId, principal, draftId, messageId }
        : accountId && sessionKey
          ? { accountId, principal, sessionKey }
          : undefined,
      preview,
    );
  }, [describe, title, accountId, principal, draftId, messageId, sessionKey, preview]);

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
    (origin.kind === "forward" || authored || !!files?.length || (!inline && !!subject.trim()));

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

  const finishDiscard = () => {
    if (accountId && !draft.identity.current(accountId)) return;
    void draft.finalize({ deleteDraft: true });
    saved?.prune();
    onClose();
  };
  const discard = () => {
    if (!draft.identity.ready || !ready || accepted.current) return;
    if (accountId && !draft.identity.current(accountId)) return;
    accepted.current = true;
    if (view) view.show("discarding");
    else finishDiscard();
  };
  const mode = view?.mode;
  const actions = useHandlers({ finishDiscard, restore: () => view?.show("floating") });
  useEffect(() => {
    if (mode !== "discarding") return;
    let pending = true;
    const undo = () => {
      if (!pending) return;
      pending = false;
      actions.restore();
    };
    const entry: UndoAction = { kind: "callback", run: undo };
    registerUndo(entry);
    const id = toast.info("Draft discarded", {
      timeout: 10000,
      action: { label: "Undo", onClick: undo },
    });
    const timer = setTimeout(() => {
      if (!pending) return;
      pending = false;
      forgetUndo(entry);
      actions.finishDiscard();
    }, 10000);
    return () => {
      accepted.current = false;
      pending = false;
      clearTimeout(timer);
      forgetUndo(entry);
      toast.close(id);
    };
  }, [mode, actions]);
  useEffect(() => {
    if (mode === "floating" || mode === "expanded") {
      const id = requestAnimationFrame(() => editorRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [mode, editorRef]);
  const close = () => {
    if (accepted.current) return;
    if (
      !meaningful &&
      !saved &&
      !draft.remote &&
      accountId &&
      draft.identity.current(accountId) &&
      (draftId || draft.saveState === "saving")
    ) {
      finishDiscard();
      return;
    }
    if (!meaningful && !saved) recovery.clear();
    if (
      draft.isLocal() ||
      draft.isSaved() ||
      !files ||
      !ready ||
      draft.remote ||
      !draft.identity.ready ||
      (!meaningful && !saved)
    )
      onClose();
    else
      void draft.flush().then((ok) => {
        if (ok) onClose();
        else if (draft.isSaved() || draft.isLocal()) onClose();
        else if (mode === "minimized") view?.show("floating");
      });
  };
  const present = (mode: "minimized" | "floating" | "expanded") => view?.show(mode);
  const stable = useHandlers({ close, flush: draft.flush });
  useLayoutEffect(() => {
    if (mode === "minimized") void stable.flush();
  }, [mode, stable]);
  const register = view?.registerClose;
  useEffect(() => register?.(stable.close), [register, stable]);
  useCloseOnEscape(close, view?.mode);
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

function useCloseOnEscape(close: () => void, mode?: string) {
  useEffect(() => {
    if (mode === "minimized" || mode === "discarding") return;
    const down = (event: KeyboardEvent) => {
      if (mode && event.target instanceof Element) {
        const panel = event.target.closest("[data-compose-window]");
        if (panel ? mode === "attached" : mode !== "attached") return;
      }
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
  }, [close, mode]);
}
