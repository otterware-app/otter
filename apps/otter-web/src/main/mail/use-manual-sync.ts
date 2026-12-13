import { listen } from "@otter/client/bridge";
import { mailApi } from "@otter/client/mail/api";
import { useEffect, useMemo } from "react";
import { manualSync } from "./manual-sync";

export function useManualSync(accountIds: string[], anySyncing: boolean) {
  const refresh = useMemo(() => manualSync(accountIds, mailApi.syncAccount), [accountIds]);
  useEffect(() => refresh.status(anySyncing), [refresh, anySyncing]);
  useEffect(() => {
    const off = listen("mail:syncNow", refresh.start);
    return () => {
      off();
      refresh.dispose();
    };
  }, [refresh]);
  return refresh.start;
}
