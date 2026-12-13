import type { ComposeAttachment } from "@otter/client/mail/types";
import { beforeUpdateRestart } from "@otter/mobile/updates";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState } from "react-native";

import { forgetDraft, recoveriesKey, retainDraft, type RecoveryDraft } from "../draft-recovery.ts";
import { mailFailure } from "../mail-actions.tsx";

export function useDraftRecovery(
  owner: string,
  recoveredId: string | undefined,
  edits: {
    signal: string;
    checkpoint: string;
    dirty: boolean;
    paused: boolean;
    files: ComposeAttachment[];
    snapshot: () => Omit<RecoveryDraft, "id" | "updated">;
  },
) {
  const queries = useQueryClient();
  const [id] = useState(() => recoveredId ?? crypto.randomUUID());
  const [saved, setSaved] = useState(recoveredId ? edits.signal : undefined);
  const stored = useRef(Boolean(recoveredId));
  const finished = useRef(false);

  async function save() {
    // Deleting while a save is in flight must queue behind that save.
    stored.current = true;
    await retainDraft(owner, { ...edits.snapshot(), id, updated: Date.now() }, edits.files);
    setSaved(edits.signal);
    void queries.invalidateQueries({ queryKey: recoveriesKey(owner) });
  }

  async function clear() {
    if (!stored.current) return;
    stored.current = false;
    try {
      await forgetDraft(owner, id);
    } catch (error) {
      stored.current = true;
      throw error;
    }
    setSaved(undefined);
    void queries.invalidateQueries({ queryKey: recoveriesKey(owner) });
  }

  const recordEdits = useEffectEvent(async () => {
    if (finished.current || edits.paused) return;
    await (edits.dirty ? save() : clear());
  });

  useEffect(() => {
    if (edits.paused || (!edits.dirty && !stored.current)) return;
    const timer = setTimeout(() => void recordEdits().catch(mailFailure), 200);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The edit and checkpoint trigger writes. The event reads the latest snapshot.
  }, [edits.dirty, edits.signal, edits.checkpoint, edits.paused]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") void recordEdits().catch(mailFailure);
    });
    const forget = beforeUpdateRestart(() => recordEdits());
    return () => {
      subscription.remove();
      forget();
      // A notification can dismiss the modal before the edit debounce has fired.
      void recordEdits().catch(mailFailure);
    };
  }, []);

  return {
    saved: saved === edits.signal,
    save,
    clear,
    finish: () => {
      finished.current = true;
    },
  };
}
