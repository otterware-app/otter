import { toast } from "@otter/ui/components/toast";
import { useSyncExternalStore } from "react";

import {
  accountingApi,
  type Account,
  type Entry,
  type Feed,
  type Tab,
  type Workspace,
} from "../shared/api";
import { errorText, useRefresh } from "../shared/hooks";

export type DialogState =
  | { type: "entry"; workspace: Workspace; accountId?: string; entry?: Entry }
  | { type: "account"; workspace: Workspace; account?: Account }
  /** `entry`: put on the tab once it's made. */
  | { type: "tab"; workspace: Workspace; tab?: Tab; entry?: Entry }
  | { type: "import"; workspace: Workspace; accountId?: string; file?: File }
  | { type: "categories"; workspace: Workspace }
  | { type: "history"; workspace: Workspace }
  | { type: "transfers"; workspace: Workspace }
  | { type: "rules"; workspace: Workspace }
  | { type: "proofs"; workspace: Workspace }
  | { type: "bankApplication" }
  | { type: "connect"; workspace: Workspace; accountId?: string; bank?: Feed["bank"] }
  | { type: "rule"; workspace: Workspace; entry: Entry }
  | { type: "workspace"; workspace?: Workspace; onCreated?: (id: string) => void }
  | { type: "deleteWorkspace"; workspace: Workspace; onDeleted: () => void };

let dialog: DialogState | null = null;
const listeners = new Set<() => void>();

export function openDialog(next: DialogState | null): void {
  dialog = next;
  for (const listener of listeners) listener();
}

export const useDialog = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => dialog,
  );

/**
 * Runs a change to the ledger and says it's done, with Undo: every change is a batch Accounting
 * can take back. Answers what the change did, or null when it failed (and said why).
 */
export function useChange(workspace: string | undefined) {
  const refresh = useRefresh();
  const undo = async (batch: string, done: string) => {
    if (!workspace) return;
    try {
      const undone = await accountingApi.undo(workspace, batch);
      await refresh(workspace);
      toast.success(
        undone.data.skipped ? `${done}, but for ${undone.data.skipped} changed since` : done,
      );
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return async <T extends { batch: string | null }>(
    run: () => Promise<T>,
    done?: string | ((result: T) => string | null),
  ): Promise<T | null> => {
    try {
      const result = await run();
      await refresh(workspace);
      const said = typeof done === "function" ? done(result) : done;
      const batch = result.batch;
      if (said)
        toast.success(
          said,
          batch ? { action: { label: "Undo", onClick: () => void undo(batch, "Undone") } } : {},
        );
      return result;
    } catch (error) {
      toast.error(errorText(error));
      return null;
    }
  };
}
