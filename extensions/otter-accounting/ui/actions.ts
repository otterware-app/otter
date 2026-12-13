import { toast } from "@otter/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { accountingApi } from "../shared/api";
import { captureAccountingSession, errorText, refresh } from "../shared/hooks";
import type { DialogVisit } from "./dialog-state";

export const DialogOwner = createContext<DialogVisit | null>(null);

type Batch = { batch: string | null };
type Description<T> = string | ((result: T) => string | null);

function useLedgerWrite(workspace?: string) {
  const client = useQueryClient();
  const visit = useContext(DialogOwner);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const visible = () => mounted.current && (!visit || visit.current());

  async function undo(batch: string, current: () => boolean) {
    if (!workspace || !current()) return;
    try {
      const { data } = await accountingApi.undo(workspace, batch);
      if (!current()) return;
      await refresh(client, workspace);
      if (current())
        toast.success(data.skipped ? `Undone, but for ${data.skipped} changed since` : "Undone");
    } catch (error) {
      if (current()) toast.error(errorText(error));
    }
  }

  return async <T extends Batch>(run: () => Promise<T>, done?: Description<T>) => {
    const current = captureAccountingSession(client);
    if (!visible() || !current()) return null;
    const result = await run();
    if (!current()) return null;
    await refresh(client, workspace);
    if (!current() || !visible()) return null;
    const said = typeof done === "function" ? done(result) : done;
    const batch = result.batch;
    if (said)
      toast.success(
        said,
        batch ? { action: { label: "Undo", onClick: () => void undo(batch, current) } } : {},
      );
    return result;
  };
}

export function useAccountingAction() {
  const client = useQueryClient();
  const visit = useContext(DialogOwner);
  return async <T>(run: () => Promise<T>, done?: (value: T) => unknown) => {
    const session = captureAccountingSession(client);
    const current = () => session() && (!visit || visit.current());
    if (!current()) return null;
    try {
      const result = await run();
      if (!current()) return null;
      if (done) await done(result);
      return current() ? result : null;
    } catch (error) {
      if (current()) toast.error(errorText(error));
      return null;
    }
  };
}

export function useChange(workspace: string | undefined) {
  const write = useLedgerWrite(workspace);
  const perform = useAccountingAction();
  return <T extends Batch>(run: () => Promise<T>, done?: Description<T>) =>
    perform(() => write(run, done));
}

export function useDialogVisit() {
  const visit = useContext(DialogOwner);
  if (!visit) throw new Error("Missing Accounting dialog.");
  return visit;
}

// Confirm handlers must reject on failure so Dialog leaves the form open for a retry.
export function useDialogActions(workspace?: string) {
  const visit = useDialogVisit();
  const write = useLedgerWrite(workspace);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const { current, close } = visit;
  const submit = async (run: () => Promise<unknown>) => {
    if (!current() || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await run();
    } catch (error) {
      if (current()) toast.error(errorText(error));
      throw error;
    } finally {
      busy.current = false;
      if (current()) setPending(false);
    }
  };
  const save = <T extends Batch>(run: () => Promise<T>, done?: Description<T>) =>
    submit(() => write(run, done));
  return {
    current,
    close: () => {
      if (!busy.current) close();
    },
    pending,
    submit,
    save,
  };
}
