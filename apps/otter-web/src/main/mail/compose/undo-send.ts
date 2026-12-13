import type { SendResult } from "@otter/contracts/mail-operations";
import { readableError } from "@otter/client/errors";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT } from "@otter/client/mail/hooks";
import { forgetUndo, registerUndo, type UndoAction } from "@otter/client/mail/undo";
import { track } from "@otter/client/usage";

export const UNDO_SEND_MS = 10_000;

export type SavedDraft = { accountId: string; messageId: string };

let openDraft: (draft: SavedDraft) => void = () => {};

export function setDraftOpener(open: (draft: SavedDraft) => void): () => void {
  openDraft = open;
  return () => {
    if (openDraft === open) openDraft = () => {};
  };
}

export function sendWithUndo({
  subject,
  send,
  savedDraft,
}: {
  subject: string;
  send: () => Promise<SendResult>;
  savedDraft: () => Promise<SavedDraft | null>;
}): void {
  let state: "waiting" | "sending" | "cancelled" = "waiting";
  const description = subject.trim() || "(no subject)";

  const cancel = () => {
    if (state !== "waiting") return;
    state = "cancelled";
    clearTimeout(timer);
    // ⌘Z took it already, and counted itself.
    if (forgetUndo(undoEntry)) track("undo");
    toast.close(toastId);
    void savedDraft()
      .catch(() => null)
      .then((draft) => {
        if (draft) {
          openDraft(draft);
          toast.info("Sending undone", { description: "The message is back in the composer." });
        } else {
          toast.info("Sending undone", { description: "Check Drafts to continue editing." });
        }
      });
  };

  const undoEntry: UndoAction = { kind: "callback", run: cancel };
  const toastId = toast.loading("Sending…", {
    description,
    action: { label: "Undo", onClick: cancel },
  });
  registerUndo(undoEntry);

  const timer = setTimeout(() => {
    if (state !== "waiting") return;
    state = "sending";
    forgetUndo(undoEntry);
    toast.update(toastId, "loading", "Sending…", { description, timeout: 0 });
    send().then(
      (result) => {
        if (result.status === "uncertain") {
          toast.update(toastId, "warning", MAY_HAVE_BEEN_SENT, { description, timeout: 0 });
        } else if (result.status === "pending") {
          toast.update(toastId, "info", "Sending in the background", { description });
        } else {
          toast.update(toastId, "success", "Sent", { description });
        }
      },
      async (error: unknown) => {
        const draft = await savedDraft().catch(() => null);
        const title = `Couldn't send “${description}”`;
        toast.update(toastId, "error", draft ? title + ". It's in Drafts" : title, {
          description: readableError(error),
          timeout: 0,
          action: draft ? { label: "Open draft", onClick: () => openDraft(draft) } : undefined,
        });
      },
    );
  }, UNDO_SEND_MS);
}
