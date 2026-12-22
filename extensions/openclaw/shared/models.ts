import { useCallback, useEffect, useState } from "react";
import { host } from "@otter/client/host";

import type { OpenClawChange, OpenClawModels } from "../shared/setup";
import { openClawApi } from "./api";

/**
 * How the gateway's agents run, read from it: its defaults and each agent's own. A change shows
 * at once and is set on the gateway; when it can't be, that's said and they're read again.
 */
export function useOpenClawAgents(agent: string) {
  const [state, setState] = useState<OpenClawModels | null>(null);

  const load = useCallback(() => {
    void openClawApi.models(agent).then(setState, () => setState(null));
  }, [agent]);
  useEffect(load, [load]);

  const change = async (gatewayAgent: string | null, change: OpenClawChange) => {
    setState(
      (s) =>
        s &&
        (gatewayAgent
          ? { ...s, agents: s.agents.map((a) => (a.id === gatewayAgent ? { ...a, ...change } : a)) }
          : { ...s, defaults: { ...s.defaults, ...change } }),
    );
    try {
      await openClawApi.change(agent, gatewayAgent, change);
    } catch (error) {
      host().notice({
        tone: "error",
        title: `Could not change it on the gateway: ${error instanceof Error ? error.message : String(error)}`,
      });
      load();
    }
  };

  return { state, change };
}
