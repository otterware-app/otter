import { readableError } from "@otter/client/errors";
import { toast } from "@otter/ui/components/toast";
import { useState } from "react";

type Change = (requestId: string, moveRequestId: string) => Promise<void>;

export function taskActions(
  current: () => boolean,
  setPending: (pending: boolean) => void,
  report: (error: unknown) => void,
) {
  let busy = false;
  const attempts = new Map<string, { requestId: string; moveRequestId: string }>();
  async function submit(key: string, change: Change, onSuccess: () => void) {
    if (busy || !current()) return;
    busy = true;
    setPending(true);
    try {
      const ids = attempts.get(key) ?? {
        requestId: crypto.randomUUID(),
        moveRequestId: crypto.randomUUID(),
      };
      attempts.set(key, ids);
      await change(ids.requestId, ids.moveRequestId);
      attempts.delete(key);
      if (current()) onSuccess();
    } catch (error) {
      if (current()) report(error);
      throw error;
    } finally {
      busy = false;
      if (current()) setPending(false);
    }
  }
  // Dialog needs a rejected promise to keep the editor open. Buttons handle errors here.
  const run = (...args: Parameters<typeof submit>) => {
    void submit(...args).catch(() => {});
  };
  return { submit, run, busy: () => busy };
}

export function useTaskActions(current: () => boolean) {
  const [pending, setPending] = useState(false);
  const [actions] = useState(() =>
    taskActions(current, setPending, (error) => toast.error(readableError(error))),
  );
  return { ...actions, pending };
}
