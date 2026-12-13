import { agentApi } from "@otter/extension-agents/client/api";
import { host } from "@otter/client/host";
import { useRef, useState } from "react";

import { useScreenFocus } from "../frame/use-screen-focus.ts";

export function useRefreshAgents(provider?: string) {
  const focus = useScreenFocus();
  const pending = useRef<AbortSignal | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    const session = focus.current;
    if (!session || pending.current === session) return;
    pending.current = session;
    setRefreshing(true);
    try {
      await agentApi.refreshProviders(provider);
    } catch {
      if (!session.aborted) host().notice({ tone: "error", title: "Couldn't refresh agents" });
    } finally {
      if (pending.current === session) {
        pending.current = null;
        setRefreshing(false);
      }
    }
  };
  return { refreshing, onRefresh };
}
