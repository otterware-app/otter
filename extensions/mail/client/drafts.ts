import type { SaveDraftParams, SaveDraftResult } from "./api.ts";
import type { MessageDetail } from "./types.ts";

export type DraftSaveState = "idle" | "saving" | "saved" | "error";

export type DraftRemoteState =
  | { kind: "conflict"; detail: MessageDetail; failed?: true }
  | { kind: "unavailable"; messageId: string }
  | { kind: "gone" };

export type PrepareDraft = (detail: MessageDetail) => Promise<() => undefined>;

/** Load attachments first. Only the current editor may apply the prepared changes. */
export async function adoptDraftVersion(
  detail: MessageDetail,
  prepare: PrepareDraft,
  current: () => boolean,
): Promise<DraftRemoteState | null> {
  try {
    const commit = await prepare(detail);
    if (!current()) return { kind: "conflict", detail };
    commit();
    return null;
  } catch {
    return { kind: "conflict", detail, failed: true };
  }
}

export type DraftAnchor = {
  sessionKey: string;
  draftId: string | null;
  messageId: string | null;
  revision: string | null;
  threadId?: string;
};

// A change of mailbox starts another provider session even if its draft ids coincide.
export type DraftBinding = Readonly<DraftAnchor & { account: string | null }>;

export function newDraft(sessionKey: string = crypto.randomUUID()): DraftBinding {
  return { account: null, draftId: null, revision: null, messageId: null, sessionKey };
}

export function revised(draft: DraftBinding, detail: MessageDetail): DraftBinding {
  return { ...draft, revision: detail.draftRevision ?? detail.id, messageId: detail.id };
}

export type RefusedSave = Extract<SaveDraftResult, { conflict: true } | { gone: true }>;
export type SavedDraft = Exclude<SaveDraftResult, RefusedSave>;

export function draftInMailbox(draft: DraftBinding, account: string): DraftBinding {
  const inAnotherMailbox = !!draft.account && draft.account !== account;
  return inAnotherMailbox ? newDraft(draft.sessionKey) : draft;
}

export function updateGuard(
  draft: DraftBinding,
): Pick<SaveDraftParams, "draftId" | "expectMessageId" | "expectRevision"> {
  if (!draft.draftId)
    return { draftId: undefined, expectMessageId: undefined, expectRevision: undefined };
  return {
    draftId: draft.draftId,
    expectMessageId: draft.messageId ?? undefined,
    expectRevision: draft.revision ?? undefined,
  };
}

export function afterSave(draft: DraftBinding, account: string, saved: SavedDraft): DraftBinding {
  const known = draft.draftId === saved.draftId ? draft : newDraft(draft.sessionKey);
  return {
    sessionKey: draft.sessionKey,
    account,
    draftId: saved.draftId,
    messageId: saved.messageId ?? known.messageId,
    revision: saved.revision ?? saved.messageId ?? known.revision,
    threadId: saved.threadId ?? draft.threadId,
  };
}

export function draftStatus(draft: {
  identity?: { changed: boolean };
  saveState: DraftSaveState;
  remoteNotice: boolean;
  remote?: DraftRemoteState | null;
}): string | null {
  if (draft.identity?.changed) return "The account changed. Reopen this draft to continue.";
  if (draft.remote?.kind === "unavailable") return "Couldn’t load the changed draft. Try again.";
  if (draft.remote?.kind === "conflict" && draft.remote.failed)
    return "Couldn't load the other version. Try again or keep yours.";
  if (draft.remoteNotice) return "Updated elsewhere";
  return draftStatusText(draft.saveState);
}

function draftStatusText(state: DraftSaveState): string | null {
  if (state === "saving") return "Saving draft…";
  if (state === "saved") return "Draft saved";
  if (state === "error") return "Couldn't save draft. Retrying…";
  return null;
}

/**
 * One save at a time. A save asked for while one is in flight runs once that one finishes, and
 * the promise handed back settles only after it: what was typed meanwhile is saved too.
 */
export function draftSaveQueue(save: () => Promise<void>) {
  let pending: Promise<void> | null = null;
  let again = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const cancelRetry = () => {
    clearTimeout(retry);
    retry = undefined;
  };
  const run = async () => {
    try {
      do {
        cancelRetry();
        again = false;
        await save();
      } while (again);
    } finally {
      pending = null;
    }
  };
  const trigger = () => {
    cancelRetry();
    if (pending) {
      again = true;
      return pending;
    }
    pending = run();
    return pending;
  };
  return {
    trigger,
    pending: () => pending,
    cancelRetry,
    retry() {
      cancelRetry();
      retry = setTimeout(() => void trigger(), 5_000);
    },
  };
}
