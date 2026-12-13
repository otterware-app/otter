import { mailApi } from "@otter/client/mail/api";
import { useSendMessage } from "@otter/client/mail/hooks";
import { showNotice } from "@otter/mobile/notices";
import { holdUpdateRestart } from "@otter/mobile/updates";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ActionSheetIOS } from "react-native";

import { mailFailure } from "../mail-actions.tsx";
import { mailPointer, sendToAgent } from "../send-to-agent.ts";
import { useScreenAction } from "../use-screen-action.ts";
import { pickAttachments, type AttachmentSource } from "./pick-attachments.ts";
import type { ComposeDraft, useComposeDraft } from "./use-compose-draft.ts";
import { useDraftRecovery } from "./use-draft-recovery.ts";

type Command = "send" | "save" | "keep" | "discard" | "handoff" | AttachmentSource;

export function useComposeActions(
  start: ComposeDraft,
  editor: ReturnType<typeof useComposeDraft>,
  earlier?: ComposeDraft["reply"],
) {
  const router = useRouter();
  const send = useSendMessage();
  const { owner, mailbox, mode, threadId } = start;
  const {
    sender,
    from,
    senderChoices,
    fields,
    files,
    setFiles,
    payload,
    dirty,
    draft,
    needsLegacyDraft,
  } = editor;
  const reply = start.reply ?? earlier;
  const action = useScreenAction<Command>();
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState<string>();
  const busy = action.busy !== null || completed;
  const canSend = !busy && editor.canSend;
  const canChooseSender =
    senderChoices.length > 1 || (from.unavailable && senderChoices.length > 0);
  const recovery = useDraftRecovery(owner, start.restored?.id, {
    signal: editor.signal,
    checkpoint: draft.saveState,
    dirty,
    paused:
      completed ||
      action.busy === "discard" ||
      action.busy === "send" ||
      action.busy === "save" ||
      action.busy === "keep",
    files,
    snapshot: () => ({
      account: sender.id === mailbox.account.id ? mailbox.look.id : sender.id,
      principal: draft.identity.principal,
      sender,
      fields,
      bodyHtml: payload.bodyHtml,
      anchor: editor.anchor(),
      reply,
      mode,
    }),
  });
  const status =
    !draft.remote && recovery.saved && !draft.isSaved() ? "Saved on this iPhone" : editor.status;
  useFocusEffect(
    useCallback(() => {
      if (!completed) return;
      if (router.canGoBack()) router.back();
      else router.replace("/");
    }, [completed, router]),
  );

  function chooseSender() {
    const current = action.capture();
    const options = senderChoices.map(({ address }) => address);
    ActionSheetIOS.showActionSheetWithOptions(
      { title: "Send from", options: [...options, "Cancel"], cancelButtonIndex: options.length },
      (index) => {
        const chosen = senderChoices[index];
        if (chosen && current()) editor.chooseSender(chosen.account, chosen.address);
      },
    );
  }

  async function sendNow() {
    await draft.finalize();
    const result = await send.mutateAsync({
      ...payload,
      ...draft.sending(sender.id),
      accountId: sender.id,
      threadId: reply?.threadId ?? (mode === "reply" || mode === "replyAll" ? threadId : undefined),
      replyToMessageId: reply?.id,
    });
    if (result.status === "uncertain")
      showNotice({ title: "Check Sent before trying again", tone: "warning" });
    else if (result.status === "pending")
      showNotice({ tone: "info", title: "Sending in the background" });
  }

  function run(command: Command) {
    if (busy || (command === "send" && !canSend)) return;
    if (command !== "keep" && (!draft.identity.ready || !draft.identity.current(sender.id))) return;
    void action
      .run(command, async (stillHere) => {
        const release = holdUpdateRestart(() => true);
        setError(undefined);
        try {
          if (command === "files" || command === "photos") {
            await pickAttachments(command, files, (added) =>
              setFiles((current) => [...current, ...added]),
            );
            return;
          }
          if (command !== "keep" && needsLegacyDraft) {
            void editor.retryLegacy();
            throw new Error(
              "Couldn't check this draft on the mail server. Keep it on this iPhone or try again.",
            );
          }
          if (command === "handoff") {
            if (!(await draft.flush())) return;
            const saved = await draft.savedDraft();
            if (!saved || !editor.fromAccount || !stillHere()) return;
            const detail = await mailApi.getMessage(saved.accountId, saved.messageId);
            if (detail && stillHere() && draft.identity.current(saved.accountId))
              sendToAgent([mailPointer(editor.fromAccount.email, detail)]);
            return;
          }
          if (command === "send") await sendNow();
          if (command === "save" && !(await draft.flush()))
            throw new Error("Couldn't save this draft. Try again or keep it on this iPhone.");
          if (command === "discard") await draft.finalize({ deleteDraft: true });
          if (command === "keep") {
            await draft.finalize();
            await recovery.save();
          } else await recovery.clear().catch(mailFailure);
          recovery.finish();
          setCompleted(true);
        } catch (cause) {
          draft.reopen();
          setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
          release();
        }
      })
      .catch(mailFailure);
  }

  function close() {
    if (!dirty) {
      recovery.finish();
      void recovery.clear().catch(mailFailure);
      setCompleted(true);
      return;
    }
    const current = action.capture();
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: "Keep this message?",
        options: ["Save to Drafts", "Keep on This iPhone", "Delete Draft", "Cancel"],
        destructiveButtonIndex: 2,
        cancelButtonIndex: 3,
      },
      (choice) => {
        const command = (["save", "keep", "discard"] as const)[choice];
        if (command && current()) run(command);
      },
    );
  }

  return {
    busy,
    canSend,
    picking: action.busy === "files" || action.busy === "photos",
    chooseSender: canChooseSender ? chooseSender : undefined,
    status,
    error,
    run,
    close,
  };
}
