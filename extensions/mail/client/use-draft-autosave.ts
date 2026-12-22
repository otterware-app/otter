import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { host } from "@otter/client/host";
import { useHandlers, useLatest } from "@otter/client/use-latest";
import { mailApi, type SaveDraftParams } from "./api.ts";
import { queryKeys } from "./query-keys.ts";
import { useEditorIdentity } from "./identity.ts";
import { useDraftChanges } from "./use-draft-changes.ts";
import type { MessageDetail } from "./types.ts";

import {
  adoptDraftVersion,
  afterSave,
  draftInMailbox,
  draftSaveQueue,
  newDraft,
  revised,
  updateGuard,
  type DraftBinding,
  type DraftAnchor,
  type DraftRemoteState,
  type DraftSaveState,
  type PrepareDraft,
  type RefusedSave,
  type SavedDraft,
} from "./drafts.ts";

type DraftContent = Pick<
  SaveDraftParams,
  "from" | "to" | "cc" | "bcc" | "subject" | "body" | "bodyHtml" | "attachments"
>;
type DraftPayload = DraftContent | { withoutAttachments: DraftContent };
type DraftInput = DraftPayload | Promise<DraftPayload | null> | null;

type SaveAttempt = {
  account: string;
  closing: { payload: DraftInput } | null;
  signal: string;
  unconfirmed?: SaveDraftParams;
};

const REMOTE_NOTICE_MS = 4_000;

// Refresh lists after editing ends: saving a Gmail draft changes its message id.
// An unresolved remote conflict saves local text as a new draft rather than overwriting either version.
export function useDraftAutosave({
  accountId,
  threadId,
  signal,
  getPayload,
  delayMs = 1500,
  enabled: ready = true,
  detached = false,
  initialDraftId,
  initialMessageId,
  initialRevision,
  initialGone,
  initialDirty = false,
  initialSessionKey,
  autosave = true,
  recovery,
  onRemoteChange,
}: {
  accountId: string | null;
  threadId?: string;
  delayMs?: number;
  signal: string;
  getPayload: (closing: boolean) => DraftInput;
  enabled?: boolean;
  detached?: boolean;
  initialDraftId?: string | null;
  initialMessageId?: string;
  initialRevision?: string;
  initialGone?: boolean;
  initialDirty?: boolean;
  initialSessionKey?: string;
  autosave?: boolean;
  recovery?: { write: (request: SaveDraftParams) => Promise<boolean>; clear: () => void };
  onRemoteChange: PrepareDraft;
}) {
  const qc = useQueryClient();
  const identity = useEditorIdentity(accountId);
  const enabled = ready && identity.ready;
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

  const [initial] = useState<DraftBinding>(() => ({
    ...newDraft(initialSessionKey),
    account: initialDraftId ? accountId : null,
    draftId: initialDraftId ?? null,
    revision: initialRevision ?? initialMessageId ?? null,
    messageId: initialMessageId ?? null,
  }));
  const binding = useRef(initial);
  const doneRef = useRef(false);
  const savingRef = useRef(false);
  const applyingRef = useRef(false);
  const closingRef = useRef<{ payload: DraftInput } | null>(null);
  const pausedRef = useRef(!!initialGone);
  const enabledFor = useLatest((account: string) => enabled && identity.current(account));
  const snapshotRef = useRef<string | null>(initialDirty ? null : signal);

  const localSnapshot = useRef<string | null>(null);
  const clearLocal = () => {
    localSnapshot.current = null;
    recovery?.clear();
  };
  const signalRef = useLatest(signal);
  const accountRef = useLatest(accountId);
  const threadRef = useLatest(threadId);
  const onRemoteChangeRef = useLatest(onRemoteChange);
  const autosaveRef = useLatest(autosave);

  useLayoutEffect(() => {
    if (initialDraftId && !binding.current.draftId) {
      binding.current = {
        ...binding.current,
        draftId: initialDraftId,
        account: accountRef.current,
      };
    }
  }, [initialDraftId, accountRef]);

  useLayoutEffect(() => {
    const current = binding.current;
    if (!accountId || !current.account || current.account === accountId || !pausedRef.current)
      return;
    // Keep the previous id for cleanup, but retire its remote read.
    binding.current = { ...current };
    pausedRef.current = false;
    remoteRef.current = null;
    showRemote(null);
  }, [accountId]);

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
    void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
    void qc.invalidateQueries({ queryKey: ["gmail:thread"] });
    void qc.invalidateQueries({ queryKey: ["gmail:labels"] });
  };

  const refreshLists = useHandlers({ refresh });
  useEffect(() => {
    if (detached && saveState === "saved") refreshLists.refresh();
  }, [detached, saveState, refreshLists]);

  const currentDraft = (target: DraftBinding) =>
    !doneRef.current &&
    !closingRef.current &&
    binding.current === target &&
    !!target.account &&
    accountRef.current === target.account &&
    enabledFor.current(target.account);

  const applyVersion = async (detail: MessageDetail) => {
    const target = binding.current;
    if (applyingRef.current || !currentDraft(target)) return false;
    const before = signalRef.current;
    applyingRef.current = true;
    pausedRef.current = true;
    try {
      const conflict = await adoptDraftVersion(
        detail,
        onRemoteChangeRef.current,
        () => currentDraft(target) && signalRef.current === before,
      );
      if (!currentDraft(target)) {
        if (binding.current === target) pausedRef.current = remoteRef.current != null;
        return false;
      }
      if (conflict) {
        setRemote(conflict);
        return false;
      }
      clearLocal();
      binding.current = revised(binding.current, detail);
      setRemote(null);
      pausedRef.current = false;
      setAdoptions((count) => count + 1);
      return true;
    } finally {
      applyingRef.current = false;
    }
  };

  const handleRemoteVersion = async (messageId: string) => {
    const target = binding.current;
    if (!target.account || !target.draftId || !currentDraft(target)) return;
    pausedRef.current = true;
    try {
      const detail = await mailApi.loadDraftVersion(target.account, target.draftId, messageId);
      if (!currentDraft(target)) return;
      qc.setQueryData(queryKeys.message(target.account, messageId), detail);
      const dirty = signalRef.current !== snapshotRef.current;
      if (dirty) {
        setRemote({ kind: "conflict", detail });
        return;
      }
      if (!(await applyVersion(detail))) return;
      setRemoteNotice(true);
    } catch {
      if (currentDraft(target)) setRemote({ kind: "unavailable", messageId });
    } finally {
      if (binding.current === target) pausedRef.current = remoteRef.current != null;
    }
  };

  const startNewDraft = () => {
    binding.current = newDraft();
  };

  const markGone = () => {
    pausedRef.current = true;
    setRemote({ kind: "gone" });
  };

  const reportLostEdits = (account: string) => {
    if (identity.current(account))
      host().notice({ tone: "error", title: "Couldn't save the last draft edits." });
    return null;
  };

  const maySave = ({ account, closing }: SaveAttempt) =>
    closing ? identity.ready && identity.current(account) : enabledFor.current(account);
  const stillEditing = (account: string) => !doneRef.current && accountRef.current === account;
  const nothingToSave = () =>
    doneRef.current ||
    savingRef.current ||
    pausedRef.current ||
    signalRef.current === snapshotRef.current;

  const refreshDraftEditedInPlace = (
    { account, closing }: SaveAttempt,
    before: DraftBinding,
    { draftId, messageId }: SavedDraft,
  ) => {
    const editedInPlace = before.draftId === draftId && before.messageId === messageId;
    if (!messageId || !editedInPlace) return;
    const queryKey = queryKeys.message(account, messageId);
    qc.removeQueries({ queryKey, type: "inactive" });
    void qc.invalidateQueries({ queryKey });
    if (!closing) void qc.invalidateQueries({ queryKey: queryKeys.messages(account, "DRAFT") });
  };

  const deleteUnchangedOriginal = async ({
    account,
    draftId,
    revision,
    sessionKey,
  }: DraftBinding) => {
    if (!account || !draftId || !revision || !identity.current(account)) return;
    await mailApi
      .deleteDraft({
        accountId: account,
        draftId,
        expectRevision: revision,
        sessionKey,
        owner: identity.owner,
        principal: identity.principalForSender(account),
      })
      .catch(() => {});
  };

  const handleRefusedSave = async (
    { account }: SaveAttempt,
    refusal: RefusedSave,
    triedToUpdate: boolean,
  ) => {
    if (!stillEditing(account)) return;
    if (closingRef.current) {
      if (!triedToUpdate) return;
      startNewDraft();
      void trigger();
      return;
    }
    if ("gone" in refusal) markGone();
    else await handleRemoteVersion(refusal.messageId);
  };

  const writeDraft = async (attempt: SaveAttempt, input: DraftPayload) => {
    const { account } = attempt;
    const missingFiles = "withoutAttachments" in input;
    if (missingFiles || !ready) startNewDraft();
    const original = binding.current;
    const target = draftInMailbox(original, account);
    attempt.unconfirmed = {
      owner: identity.owner,
      principal: identity.principalForSender(account),
      accountId: account,
      sessionKey: target.sessionKey,
      ...updateGuard(target),
      ...(missingFiles ? input.withoutAttachments : input),
      threadId: threadRef.current ?? target.threadId,
    };
    const result = await mailApi.saveDraft(attempt.unconfirmed);
    attempt.unconfirmed = undefined;
    if (!identity.current(account)) {
      setSaveState("idle");
      return;
    }
    if ("gone" in result || "conflict" in result) {
      setSaveState("idle");
      await handleRefusedSave(attempt, result, !!target.draftId);
      return;
    }
    binding.current = afterSave(target, account, result);
    refreshDraftEditedInPlace(attempt, target, result);
    if (missingFiles)
      host().notice({
        tone: "info",
        title: "Saved a separate draft without attachments",
        body: "Some files couldn't be downloaded. Attach them again before sending.",
      });
    clearLocal();
    snapshotRef.current = attempt.signal;
    setSaveState("saved");
    if (target !== original) await deleteUnchangedOriginal(original);
  };

  const handleFailedSave = async ({ account, closing, signal, unconfirmed }: SaveAttempt) => {
    const kept =
      unconfirmed &&
      !doneRef.current &&
      identity.current(account) &&
      (await recovery?.write(unconfirmed).catch(() => false));
    if (kept) localSnapshot.current = signal;
    setSaveState("error");
    if (doneRef.current || !autosaveRef.current) return;
    if (closing && !kept) reportLostEdits(account);
    else if (!closingRef.current) saves.retry();
  };

  const save = async () => {
    const account = accountRef.current;
    if (!account || nothingToSave()) return;
    const attempt: SaveAttempt = {
      account,
      closing: closingRef.current,
      signal: signalRef.current,
    };
    if (!maySave(attempt)) return;
    try {
      const requested = attempt.closing ? attempt.closing.payload : getPayload(false);
      if (!requested) return;
      savingRef.current = true;
      setSaveState("saving");
      const input = requested instanceof Promise ? await requested : requested;
      if (input && maySave(attempt) && stillEditing(account)) await writeDraft(attempt, input);
      else setSaveState("idle");
    } catch {
      await handleFailedSave(attempt);
    } finally {
      savingRef.current = false;
    }
  };
  const latest = useHandlers({ save });
  const [saves] = useState(() => draftSaveQueue(latest.save));
  const trigger = saves.trigger;

  useEffect(() => {
    if (!autosave || !enabled) return;
    const timer = setTimeout(() => void trigger(), delayMs);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [signal, delayMs, trigger, autosave, enabled]);

  const markGoneForEffect = useLatest(markGone);
  useEffect(() => {
    if (initialGone) markGoneForEffect.current();
  }, [initialGone, markGoneForEffect]);
  useDraftChanges(
    () => {
      const account = accountRef.current;
      if (!account || !enabledFor.current(account) || binding.current.account !== account)
        return null;
      return doneRef.current || pausedRef.current || savingRef.current ? null : binding.current;
    },
    markGone,
    handleRemoteVersion,
  );

  const { close } = useHandlers({
    close() {
      closingRef.current = { payload: null };
      saves.cancelRetry();
      if (!autosave || doneRef.current || signal === localSnapshot.current) {
        refresh();
        return;
      }
      const dirty = signal !== snapshotRef.current;
      if (pausedRef.current && dirty) {
        startNewDraft();
        pausedRef.current = false;
      }
      // Claim downloads before passive cleanup. A delayed or conflicted save must
      // reuse this snapshot even after the editor and its file handles are gone.
      if (
        (dirty || savingRef.current) &&
        accountId &&
        identity.ready &&
        identity.current(accountId)
      ) {
        try {
          const payload = getPayload(true);
          closingRef.current.payload =
            payload instanceof Promise ? payload.catch(() => reportLostEdits(accountId)) : payload;
        } catch {
          reportLostEdits(accountId);
        }
      }
      void trigger().finally(refresh);
    },
  });
  useLayoutEffect(() => {
    closingRef.current = null;
    return close;
  }, [close]);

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
    binding.current = revised(binding.current, current.detail);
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
    const account = accountRef.current;
    if (pausedRef.current || doneRef.current || !account || !enabledFor.current(account))
      return false;
    const before = signalRef.current;
    if (ensureDraft && (binding.current.account !== account || !binding.current.draftId))
      snapshotRef.current = null;
    await trigger();
    return (
      !pausedRef.current &&
      !doneRef.current &&
      !closingRef.current &&
      accountRef.current === account &&
      enabledFor.current(account) &&
      signalRef.current === before &&
      snapshotRef.current === before &&
      (!ensureDraft || (binding.current.account === account && !!binding.current.draftId))
    );
  };

  const finalize = async (opts?: { deleteDraft?: boolean }) => {
    doneRef.current = true;
    saves.cancelRetry();
    await saves.pending();
    clearLocal();
    // Delete by id, or through the session: the backend waits for any save
    // still in flight and removes whatever draft it became.
    const account = binding.current.account ?? accountRef.current;
    if (opts?.deleteDraft && account && identity.current(account)) {
      try {
        const result = await mailApi.deleteDraft({
          accountId: account,
          sessionKey: binding.current.sessionKey,
          draftId: binding.current.draftId ?? undefined,
          expectRevision: binding.current.revision ?? undefined,
          owner: identity.owner,
          principal: identity.principalForSender(account),
        });
        if (!result.ok && identity.current(account)) {
          host().notice({
            tone: "error",
            title: "This draft changed elsewhere. The newer version was kept.",
          });
        }
      } catch {
        if (identity.current(account))
          host().notice({
            tone: "error",
            title: "Couldn’t confirm the discard. Check Drafts and try again.",
          });
      }
      startNewDraft();
    }
    refresh();
  };

  const savedDraft = async (): Promise<{ accountId: string; messageId: string } | null> => {
    await saves.pending();
    clearLocal();
    const account = binding.current.account;
    const draftId = binding.current.draftId;
    if (!account || !identity.current(account)) return null;
    // Sending may have saved it again since (a new message id): ask for its current version.
    const current = draftId
      ? await mailApi.getDraftVersion(account, draftId).catch(() => null)
      : null;
    const messageId = current?.messageId ?? binding.current.messageId;
    return identity.current(account) && messageId ? { accountId: account, messageId } : null;
  };

  /** What sending needs to send the draft itself: the backend knows the session's draft. */
  const sending = (accountId: string) => {
    if (
      pausedRef.current ||
      remoteRef.current ||
      !enabledFor.current(accountId) ||
      accountRef.current !== accountId
    )
      throw new Error("Check this draft before sending.");
    const draftId = binding.current.account === accountId ? binding.current.draftId : null;
    return {
      owner: identity.owner,
      principal: identity.principalForSender(accountId),
      sessionKey: binding.current.sessionKey,
      draftId: draftId ?? undefined,
      expectRevision: draftId ? (binding.current.revision ?? undefined) : undefined,
    };
  };

  const anchor = (account: string): DraftAnchor => ({
    sessionKey: binding.current.sessionKey,
    draftId: binding.current.account === account ? binding.current.draftId : null,
    messageId: binding.current.account === account ? binding.current.messageId : null,
    revision: binding.current.account === account ? binding.current.revision : null,
    threadId:
      threadRef.current ??
      (binding.current.account === account ? binding.current.threadId : undefined),
  });

  const reopen = () => {
    doneRef.current = false;
  };

  return {
    identity,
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
    isLocal: () => localSnapshot.current === signalRef.current,
    isSaved: () => signalRef.current === snapshotRef.current,
  };
}
