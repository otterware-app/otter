import { useEffect } from "react";
import { host } from "@otter/client/host";
import { useHandlers } from "@otter/client/use-latest";
import { mailApi } from "./api.ts";
import type { DraftBinding } from "./drafts.ts";

const REMOTE_CHECK_MS = 10_000;

export function useDraftChanges(
  current: () => DraftBinding | null,
  gone: () => void,
  changed: (messageId: string) => Promise<void>,
) {
  const handlers = useHandlers({ current, gone, changed });
  useEffect(() => {
    let closed = false;
    let reading = false;
    const check = async () => {
      if (closed || reading || !host().focused()) return;
      const target = handlers.current();
      if (!target?.account || !target.draftId || !target.revision) return;
      reading = true;
      try {
        const { messageId, revision } = await mailApi.getDraftVersion(
          target.account,
          target.draftId,
        );
        if (closed || handlers.current() !== target) return;
        if (messageId === null) handlers.gone();
        else if ((revision ?? messageId) !== target.revision) await handlers.changed(messageId);
      } catch {
        // A failed poll says nothing about the remote version. Saves recheck it.
      } finally {
        reading = false;
      }
    };
    const timer = setInterval(() => void check(), REMOTE_CHECK_MS);
    const offFocus = host().onFocusChange(() => void check());
    return () => {
      closed = true;
      clearInterval(timer);
      offFocus();
    };
  }, [handlers]);
}
