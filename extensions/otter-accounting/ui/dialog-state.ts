import type { MessageTarget } from "@otter/otter-web/extension-kit";
import type { Account, Entry, Feed, Tab, Workspace } from "../shared/api";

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
  | { type: "deleteWorkspace"; workspace: Workspace; onDeleted: () => void }
  | { type: "send"; email: MessageTarget };

export type DialogVisit = {
  id: number;
  request: DialogState;
  current: () => boolean;
  close: () => void;
};
let dialog: DialogVisit | null = null;
let sequence = 0;
const listeners = new Set<() => void>();
export const activeDialog = () => dialog;
export function subscribeDialogs(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function dismissDialog() {
  sequence++;
  dialog = null;
  for (const listener of listeners) listener();
}

export function openDialog(request: DialogState) {
  const id = ++sequence;
  const current = () => id === sequence;
  dialog = {
    id,
    request,
    current,
    close: () => {
      if (current()) dismissDialog();
    },
  };
  for (const listener of listeners) listener();
}

export function pendingDialog() {
  dismissDialog();
  const id = sequence;
  return () => id === sequence;
}
