import { closeTab, setTabWaiting } from "@otter/otter-web/extension-kit";
import { toast } from "@otter/ui/components/toast";
import { useEffect, type Dispatch, type SetStateAction } from "react";
import { useFeeds, useRefresh } from "../../shared/hooks";
import { bankConnected, type BankWait } from "./bank-connection";

export type { BankWait };

export function BankWaiter({
  wait,
  setWait,
}: {
  wait: BankWait;
  setWait: Dispatch<SetStateAction<BankWait | null>>;
}) {
  const { workspace, bank, tab } = wait;
  const refresh = useRefresh();
  const feeds = useFeeds(workspace, true);
  const connected = feeds.isFetchedAfterMount && bankConnected(wait, feeds.data ?? []);
  useEffect(() => {
    let active = true;
    const stop = () => {
      if (active) setWait((latest) => (latest === wait ? null : latest));
    };
    const timeout = setTimeout(stop, 15 * 60_000);
    const text = `Sign in to ${bank.name} and allow Otter to read your accounts.`;
    if (tab) setTabWaiting(tab, { text, onStop: stop });
    const id = tab
      ? null
      : toast.loading(`Finish at ${bank.name}`, {
          description: "Sign in at your bank and allow Otter to read the account.",
          action: { label: "Stop waiting", onClick: stop },
          onClose: stop,
        });
    return () => {
      active = false;
      clearTimeout(timeout);
      if (tab) setTabWaiting(tab, null);
      if (id !== null) toast.close(id);
    };
  }, [wait, setWait, bank, tab]);
  useEffect(() => {
    if (!connected) return;
    setWait((latest) => (latest === wait ? null : latest));
    void refresh(workspace);
    toast.success(`${bank.name} is connected`);
    if (tab) closeTab(tab);
  }, [connected, setWait, wait, refresh, workspace, bank, tab]);
  return null;
}
