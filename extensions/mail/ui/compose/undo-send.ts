import type { SendResult } from "@otter/contracts/mail-operations";
import type { QueryClient } from "@tanstack/react-query";
import { readableError } from "@otter/client/errors";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT } from "../../client/hooks.ts";
import { mailIdentity } from "../../client/identity.ts";
import { cachedPrincipal } from "../../client/mailbox-cache.ts";
import { forgetUndo, registerUndo, type UndoAction } from "../../client/undo.ts";
import { track } from "@otter/client/usage";

export const UNDO_SEND_MS = 10_000;

export type SavedDraft = { accountId: string; messageId: string };

let openDraft: ((draft: SavedDraft) => void) | undefined;

export function openSavedDraft(draft: SavedDraft) {
  openDraft?.(draft);
}

export function setDraftOpener(open: (draft: SavedDraft) => void): () => void {
  openDraft = open;
  return () => {
    if (openDraft === open) openDraft = undefined;
  };
}

export function sendWithUndo({
  subject,
  send,
  savedDraft,
  mailbox,
}: {
  subject: string;
  send: () => Promise<SendResult>;
  savedDraft: () => Promise<SavedDraft | null>;
  mailbox?: { client: QueryClient; id: string; principal: string };
}): void {
  const owner = mailIdentity.read();
  let retired = false;
  const current = () =>
    !retired &&
    mailIdentity.read() === owner &&
    (!mailbox || cachedPrincipal(mailbox.client, mailbox.id) === mailbox.principal);
  if (!owner || !current()) throw new Error("Check the signed-in account before sending.");
  const description = subject.trim() || "(no subject)";
  let waiting = true;
  const undoEntry: UndoAction = { kind: "callback", run: cancel };
  const toastId = toast.loading("Sending…", {
    description,
    action: { label: "Undo", onClick: cancel },
  });
  const timer = setTimeout(() => void submit(), UNDO_SEND_MS);
  const stopOwner = mailIdentity.subscribe(checkOwner);
  const stopMailbox = mailbox?.client.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] === "gmail:accounts") checkOwner();
  });
  registerUndo(undoEntry);

  function release() {
    stopOwner();
    stopMailbox?.();
  }

  function checkOwner() {
    if (current()) return;
    retired = true;
    if (waiting) {
      waiting = false;
      clearTimeout(timer);
      forgetUndo(undoEntry);
    }
    toast.close(toastId);
    release();
  }

  function cancel() {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    // Keyboard Undo has already popped the entry and counted it.
    if (forgetUndo(undoEntry)) track("undo");
    toast.close(toastId);
    void savedDraft()
      .catch(() => null)
      .then((draft) => {
        if (!current()) return;
        if (draft && openDraft) {
          openDraft(draft);
          toast.info("Sending undone", { description: "The message is back in the composer." });
        } else {
          toast.info("Sending undone", { description: "Check Drafts to continue editing." });
        }
      })
      .finally(release);
  }

  async function submit() {
    if (!waiting) return;
    waiting = false;
    forgetUndo(undoEntry);
    toast.update(toastId, "loading", "Sending…", { description, timeout: 0 });
    try {
      const result = await send();
      if (!current()) return;
      if (result.status === "uncertain") {
        toast.update(toastId, "warning", MAY_HAVE_BEEN_SENT, { description, timeout: 0 });
      } else if (result.status === "pending") {
        toast.update(toastId, "info", "Sending in the background", { description });
      } else {
        toast.update(toastId, "success", "Sent", { description });
      }
    } catch (error) {
      if (!current()) return;
      const draft = await savedDraft().catch(() => null);
      if (!current()) return;
      const title = `Couldn't send “${description}”`;
      toast.update(toastId, "error", draft ? title + ". It's in Drafts" : title, {
        description: readableError(error),
        timeout: 0,
        action: draft
          ? {
              label: "Open draft",
              onClick: () => {
                if (current()) openDraft?.(draft);
              },
            }
          : undefined,
      });
    } finally {
      release();
    }
  }
}
