import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { host } from "../host.ts";
import { useHandlers, useLatest } from "../use-latest.ts";
import { mailApi } from "./api.ts";
import type { ComposeAttachment, MessageDetail } from "./types.ts";

export type DraftSaveState = "idle" | "saving" | "saved" | "error";

export type DraftRemoteState =
  | { kind: "conflict"; detail: MessageDetail; failed?: true }
  | { kind: "unavailable"; messageId: string }
  | { kind: "gone" };

type PrepareDraft = (detail: MessageDetail) => Promise<() => undefined>;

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

const REMOTE_CHECK_MS = 10_000;
const REMOTE_NOTICE_MS = 4_000;

// Refresh lists after editing ends: saving a Gmail draft changes its message id.
// An unresolved remote conflict saves local text as a new draft rather than overwriting either version.
export function useDraftAutosave({
  accountId,
  threadId,
  signal,
  getPayload,
  delayMs = 1500,
  enabled = true,
  initialDraftId,
  initialMessageId,
  initialRevision,
  initialGone,
  initialDirty = false,
  initialSessionKey,
  autosave = true,
  onRemoteChange,
}: {
  accountId: string | null;
  threadId?: string;
  delayMs?: number;
  signal: string;
  getPayload: () => {
    from?: string;
    to: string;
    cc?: string;
    bcc?: string;
    subject: string;
    body: string;
    bodyHtml: string;
    attachments?: ComposeAttachment[];
  } | null;
  enabled?: boolean;
  initialDraftId?: string | null;
  initialMessageId?: string;
  initialRevision?: string;
  initialGone?: boolean;
  initialDirty?: boolean;
  initialSessionKey?: string;
  autosave?: boolean;
  onRemoteChange: PrepareDraft;
}) {
  const qc = useQueryClient();
  const [saveState, setSaveState] = useState<DraftSaveState>("idle");
  const [remote, showRemote] = useState<DraftRemoteState | null>(
    initialGone ? { kind: "gone" } : null,
  );
  const remoteRef = useRef(remote);
  const setRemote = (state: DraftRemoteState | null) => {
    remoteRef.current = state;
    showRemote(state);
  };
  const [remoteNotice, setRemoteNotice] = useState(false);

  const draftIdRef = useRef<string | null>(initialDraftId ?? null);
  const draftAccountRef = useRef<string | null>(initialDraftId ? accountId : null);
  const versionRef = useRef<string | null>(initialRevision ?? initialMessageId ?? null);
  const messageIdRef = useRef<string | null>(initialMessageId ?? null);
  // Thread Gmail assigned on the first save. Without pinning it, every update
  // re-threads the draft — a new list row per save until sync reconciles.
  const adoptedThreadRef = useRef<string | null>(null);
  const doneRef = useRef(false);
  const savingRef = useRef(false);
  const applyingRef = useRef(false);
  const unmountedRef = useRef(false);
  const pausedRef = useRef(!!initialGone);
  const enabledRef = useLatest(enabled);
  // Core's session keeps the draft id the last save made: a new draft needs a new session.
  const sessionKeyRef = useRef(initialSessionKey ?? crypto.randomUUID());
  const snapshotRef = useRef<string | null>(initialDirty ? null : signal);

  const signalRef = useLatest(signal);
  const accountRef = useLatest(accountId);
  const threadRef = useLatest(threadId);
  const getPayloadRef = useLatest(getPayload);
  const onRemoteChangeRef = useLatest(onRemoteChange);
  const autosaveRef = useLatest(autosave);

  useLayoutEffect(() => {
    if (initialDraftId && !draftIdRef.current) {
      draftIdRef.current = initialDraftId;
      draftAccountRef.current = accountRef.current;
    }
  }, [initialDraftId, accountRef]);

  // Capture the editor's committed version before the user can type another edit.
  const [adoptions, setAdoptions] = useState(0);
  useLayoutEffect(() => {
    if (!adoptions) return;
    snapshotRef.current = signalRef.current;
  }, [adoptions, signalRef]);

  useEffect(() => {
    if (!remoteNotice) return;
    const timer = setTimeout(() => setRemoteNotice(false), REMOTE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [remoteNotice]);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["gmail:messages"] });
    void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
    void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
    void qc.invalidateQueries({ queryKey: ["gmail:thread"] });
    void qc.invalidateQueries({ queryKey: ["gmail:labels"] });
  };
  const refreshRef = useLatest(refresh);

  const applyVersion = async (detail: MessageDetail) => {
    if (applyingRef.current || doneRef.current || unmountedRef.current) return false;
    const account = accountRef.current;
    const draftId = draftIdRef.current;
    const before = signalRef.current;
    const sameDraft = () =>
      !doneRef.current &&
      !unmountedRef.current &&
      accountRef.current === account &&
      draftIdRef.current === draftId;
    applyingRef.current = true;
    pausedRef.current = true;
    try {
      const conflict = await adoptDraftVersion(
        detail,
        onRemoteChangeRef.current,
        () => sameDraft() && signalRef.current === before,
      );
      if (!sameDraft()) {
        pausedRef.current = remoteRef.current != null;
        return false;
      }
      if (conflict) {
        setRemote(conflict);
        return false;
      }
      versionRef.current = detail.draftRevision ?? detail.id;
      messageIdRef.current = detail.id;
      setRemote(null);
      pausedRef.current = false;
      setAdoptions((count) => count + 1);
      return true;
    } finally {
      applyingRef.current = false;
    }
  };

  const handleRemoteVersion = async (messageId: string) => {
    const account = accountRef.current;
    const draftId = draftIdRef.current;
    if (!account || !draftId) return;
    pausedRef.current = true;
    try {
      const detail = await mailApi.loadDraftVersion(account, draftId, messageId);
      if (
        doneRef.current ||
        unmountedRef.current ||
        accountRef.current !== account ||
        draftIdRef.current !== draftId
      ) {
        pausedRef.current = remoteRef.current != null;
        return;
      }
      const dirty = signalRef.current !== snapshotRef.current;
      if (dirty) {
        setRemote({ kind: "conflict", detail });
        return;
      }
      if (!(await applyVersion(detail))) return;
      setRemoteNotice(true);
    } catch {
      if (!doneRef.current && accountRef.current === account && draftIdRef.current === draftId)
        setRemote({ kind: "unavailable", messageId });
      pausedRef.current = remoteRef.current != null;
    }
  };

  const startNewDraft = () => {
    draftIdRef.current = null;
    draftAccountRef.current = null;
    versionRef.current = null;
    messageIdRef.current = null;
    sessionKeyRef.current = crypto.randomUUID();
  };

  const markGone = () => {
    pausedRef.current = true;
    setRemote({ kind: "gone" });
  };

  const save = async () => {
    const account = accountRef.current;
    if (!account || doneRef.current || savingRef.current || pausedRef.current) return;
    if (!enabledRef.current || signalRef.current === snapshotRef.current) return;
    const payload = getPayloadRef.current();
    if (!payload) return;
    const snapshotAtSave = signalRef.current;
    savingRef.current = true;
    setSaveState("saving");
    try {
      if (draftIdRef.current && draftAccountRef.current && draftAccountRef.current !== account) {
        try {
          await mailApi.deleteDraft(draftAccountRef.current, draftIdRef.current);
        } catch {
          // orphan gets reconciled by sync
        }
        startNewDraft();
        adoptedThreadRef.current = null;
      }
      const res = await mailApi.saveDraft({
        accountId: account,
        draftId: draftIdRef.current ?? undefined,
        sessionKey: sessionKeyRef.current,
        expectMessageId: draftIdRef.current ? (messageIdRef.current ?? undefined) : undefined,
        expectRevision: draftIdRef.current ? (versionRef.current ?? undefined) : undefined,
        ...payload,
        threadId: threadRef.current ?? adoptedThreadRef.current ?? undefined,
      });
      if ("gone" in res) {
        setSaveState("idle");
        markGone();
        return;
      }
      if ("conflict" in res) {
        setSaveState("idle");
        await handleRemoteVersion(res.messageId);
        return;
      }
      draftIdRef.current = res.draftId;
      draftAccountRef.current = account;
      if (res.messageId) {
        messageIdRef.current = res.messageId;
        versionRef.current = res.revision ?? res.messageId;
      }
      if (!threadRef.current && res.threadId) adoptedThreadRef.current = res.threadId;
      snapshotRef.current = snapshotAtSave;
      setSaveState("saved");
    } catch {
      setSaveState("error");
      // Retry while the composer is open; a closed one's last save carries on
      // in the backend (same session, so no duplicate draft).
      if (!unmountedRef.current && autosaveRef.current) setTimeout(() => void trigger(), 5000);
    } finally {
      savingRef.current = false;
    }
  };
  const latest = useHandlers({ save });
  // finalize awaits the unmount flush through it before deleting (the send
  // path closes the composer first, optimistically).
  const [saves] = useState(() => draftSaveQueue(latest.save));
  const trigger = saves.trigger;

  useEffect(() => {
    if (!autosave || !enabled) return;
    const timer = setTimeout(() => void trigger(), delayMs);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [signal, delayMs, trigger, autosave, enabled]);

  const handleRemoteVersionForEffect = useLatest(handleRemoteVersion);
  const markGoneForEffect = useLatest(markGone);
  useEffect(() => {
    if (initialGone) markGoneForEffect.current();
  }, [initialGone, markGoneForEffect]);
  useEffect(() => {
    const check = async () => {
      const account = accountRef.current;
      const draftId = draftIdRef.current;
      const version = versionRef.current;
      if (
        !enabledRef.current ||
        !account ||
        !draftId ||
        !version ||
        draftAccountRef.current !== account
      )
        return;
      if (doneRef.current || pausedRef.current || savingRef.current) return;
      if (!host().focused()) return;
      try {
        const { messageId, revision } = await mailApi.getDraftVersion(account, draftId);
        if (
          doneRef.current ||
          unmountedRef.current ||
          savingRef.current ||
          pausedRef.current ||
          account !== accountRef.current ||
          draftId !== draftIdRef.current ||
          version !== versionRef.current
        )
          return;
        if (messageId === null) markGoneForEffect.current();
        else if ((revision ?? messageId) !== versionRef.current)
          await handleRemoteVersionForEffect.current(messageId);
      } catch {
        // A failed poll says nothing about the remote version. Saves recheck it.
      }
    };
    const timer = setInterval(() => void check(), REMOTE_CHECK_MS);
    const offFocus = host().onFocusChange(() => void check());
    return () => {
      clearInterval(timer);
      offFocus();
    };
  }, [accountRef, enabledRef, handleRemoteVersionForEffect, markGoneForEffect]);

  const startNewDraftForEffect = useLatest(startNewDraft);
  // Flush the last edits and refresh the lists once, on the way out. With an
  // unresolved conflict (or the draft gone), the user's text is kept as a new
  // draft instead of overwriting the other version.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (!autosaveRef.current || doneRef.current) {
        refreshRef.current();
        return;
      }
      if (remoteRef.current && signalRef.current !== snapshotRef.current) {
        startNewDraftForEffect.current();
        pausedRef.current = false;
      }
      void trigger().finally(() => refreshRef.current());
    };
  }, [refreshRef, trigger, autosaveRef, startNewDraftForEffect, signalRef]);

  const takeTheirs = () => {
    const current = remoteRef.current;
    if (current?.kind === "unavailable") {
      void handleRemoteVersion(current.messageId);
      return;
    }
    if (current?.kind !== "conflict" || !pausedRef.current) return;
    void applyVersion(current.detail);
  };

  const keepMine = () => {
    const current = remoteRef.current;
    if (current?.kind !== "conflict" || applyingRef.current) return;
    versionRef.current = current.detail.draftRevision ?? current.detail.id;
    messageIdRef.current = current.detail.id;
    snapshotRef.current = null;
    setRemote(null);
    pausedRef.current = false;
    void trigger();
  };

  const saveAsNew = () => {
    startNewDraft();
    snapshotRef.current = null;
    setRemote(null);
    pausedRef.current = false;
    void trigger();
  };

  const flush = async ({ ensureDraft = false }: { ensureDraft?: boolean } = {}) => {
    if (pausedRef.current || doneRef.current || !enabledRef.current) return false;
    const before = signalRef.current;
    if (ensureDraft && !draftIdRef.current) snapshotRef.current = null;
    await trigger();
    return (
      !pausedRef.current &&
      !doneRef.current &&
      !unmountedRef.current &&
      enabledRef.current &&
      signalRef.current === before &&
      snapshotRef.current === before &&
      (!ensureDraft || !!draftIdRef.current)
    );
  };

  const finalize = async (opts?: { deleteDraft?: boolean }) => {
    doneRef.current = true;
    await saves.pending();
    // Delete by id, or through the session: the backend waits for any save
    // still in flight and removes whatever draft it became.
    const account = draftAccountRef.current ?? accountRef.current;
    if (opts?.deleteDraft && account) {
      try {
        await mailApi.deleteSessionDraft(
          account,
          sessionKeyRef.current,
          draftIdRef.current ?? undefined,
        );
      } catch {
        // sync reconciles leftovers
      }
      draftIdRef.current = null;
    }
    refreshRef.current();
  };

  const savedDraft = async (): Promise<{ accountId: string; messageId: string } | null> => {
    await saves.pending();
    const account = draftAccountRef.current;
    const draftId = draftIdRef.current;
    // Sending may have saved it again since (a new message id): ask for its current version.
    const current =
      account && draftId ? await mailApi.getDraftVersion(account, draftId).catch(() => null) : null;
    const messageId = current?.messageId ?? messageIdRef.current;
    return account && messageId ? { accountId: account, messageId } : null;
  };

  /** What sending needs to send the draft itself: the backend knows the session's draft. */
  const sending = (accountId: string) => {
    if (
      pausedRef.current ||
      remoteRef.current ||
      !enabledRef.current ||
      accountRef.current !== accountId
    )
      throw new Error("Check this draft before sending.");
    const draftId = draftAccountRef.current === accountId ? draftIdRef.current : null;
    return {
      sessionKey: sessionKeyRef.current,
      draftId: draftId ?? undefined,
      expectRevision: draftId ? (versionRef.current ?? undefined) : undefined,
    };
  };

  const anchor = (account: string): DraftAnchor => ({
    sessionKey: sessionKeyRef.current,
    draftId: draftAccountRef.current === account ? draftIdRef.current : null,
    messageId: draftAccountRef.current === account ? messageIdRef.current : null,
    revision: draftAccountRef.current === account ? versionRef.current : null,
    threadId: threadRef.current ?? adoptedThreadRef.current ?? undefined,
  });

  const reopen = () => {
    doneRef.current = false;
  };

  return {
    saveState,
    remote,
    remoteNotice,
    takeTheirs,
    keepMine,
    saveAsNew,
    finalize,
    flush,
    savedDraft,
    sending,
    reopen,
    anchor,
    isSaved: () => signalRef.current === snapshotRef.current,
  };
}

export function draftStatus(draft: {
  saveState: DraftSaveState;
  remoteNotice: boolean;
  remote?: DraftRemoteState | null;
}): string | null {
  if (draft.remote?.kind === "unavailable") return "Couldn’t load the changed draft. Try again.";
  if (draft.remote?.kind === "conflict" && draft.remote.failed)
    return "Couldn't load the other version. Try again or keep yours.";
  if (draft.remoteNotice) return "Updated elsewhere";
  return draftStatusText(draft.saveState);
}

export function draftStatusText(state: DraftSaveState): string | null {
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
  const run = async () => {
    try {
      do {
        again = false;
        await save();
      } while (again);
    } finally {
      pending = null;
    }
  };
  return {
    trigger(): Promise<void> {
      if (pending) {
        again = true;
        return pending;
      }
      pending = run();
      return pending;
    },
    pending: () => pending,
  };
}
