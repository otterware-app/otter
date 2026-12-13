import { listen } from "@otter/client/bridge";
import { useLatest } from "@otter/client/use-latest";
import { useOpenWorkspace } from "@otter/otter-web/extension-kit";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useAccountingEvents } from "../../shared/hooks";
import { DialogOwner } from "../actions";
import { activeDialog, dismissDialog, subscribeDialogs, type DialogState } from "../dialog-state";
import { resetFilters } from "../place";
import { bindAccountingOpener } from "../search";
import { BankWaiter, type BankWait } from "./bank-waiter";
import { ConnectBankDialog } from "./bank-dialogs";
import { OwnBankApplicationDialog } from "./bank-application-dialog";
import { AccountDialog } from "./account-dialog";
import { CategoriesDialog } from "./categories-dialog";
import { EntryDialog } from "./entry-dialog";
import { ImportDialog } from "./import-dialog";
import { HistoryDialog, TransfersDialog } from "./ledger-dialogs";
import { ProofsDialog } from "./proofs-dialog";
import { SendToAccounting } from "./send-to-accounting";
import { RuleDialog, RulesDialog } from "./rule-dialogs";
import { TabDialog } from "./tab-dialog";
import { DeleteWorkspaceDialog, WorkspaceDialog } from "./workspace-dialogs";

export function OtterAccountingDialogs() {
  useAccountingEvents();
  const client = useQueryClient();
  const visit = useSyncExternalStore(subscribeDialogs, activeDialog);
  const [wait, setWait] = useState<BankWait | null>(null);
  const openWorkspace = useLatest(useOpenWorkspace());
  useEffect(() => {
    const unbind = bindAccountingOpener({
      client,
      open: (location, item) => openWorkspace.current("accounting", { location, item }),
    });
    const reset = () => {
      dismissDialog();
      resetFilters();
      setWait(null);
    };
    const off = listen("otterAccounting:account", reset);
    return () => {
      off();
      unbind();
      dismissDialog();
      resetFilters();
    };
  }, [client, openWorkspace]);
  return (
    <>
      {wait && <BankWaiter wait={wait} setWait={setWait} />}
      {visit && (
        <DialogOwner.Provider key={visit.id} value={visit}>
          <AccountingDialog dialog={visit.request} onWait={setWait} />
        </DialogOwner.Provider>
      )}
    </>
  );
}

function AccountingDialog({
  dialog,
  onWait,
}: {
  dialog: DialogState;
  onWait: (wait: BankWait) => void;
}) {
  if (dialog.type === "send") return <SendToAccounting email={dialog.email} />;
  if (dialog.type === "entry") return <EntryDialog {...dialog} />;
  if (dialog.type === "account") return <AccountDialog {...dialog} />;
  if (dialog.type === "tab") return <TabDialog {...dialog} />;
  if (dialog.type === "import") return <ImportDialog {...dialog} />;
  if (dialog.type === "categories") return <CategoriesDialog {...dialog} />;
  if (dialog.type === "history") return <HistoryDialog {...dialog} />;
  if (dialog.type === "transfers") return <TransfersDialog {...dialog} />;
  if (dialog.type === "rules") return <RulesDialog {...dialog} />;
  if (dialog.type === "proofs") return <ProofsDialog {...dialog} />;
  if (dialog.type === "bankApplication") return <OwnBankApplicationDialog />;
  if (dialog.type === "connect") return <ConnectBankDialog {...dialog} onWait={onWait} />;
  if (dialog.type === "rule") return <RuleDialog {...dialog} />;
  if (dialog.type === "workspace") return <WorkspaceDialog {...dialog} />;
  return <DeleteWorkspaceDialog {...dialog} />;
}
