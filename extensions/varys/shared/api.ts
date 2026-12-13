import { agentClientFor } from "@otter/extension-agents/client/agent-client";

import type { VarysCalls } from "./operations.ts";

const ipc = agentClientFor<VarysCalls>();

export const varysApi = {
  connectVarys: (agent: string, params: { link: string } | { address: string; code: string }) =>
    ipc("agent:connectVarys", { agent, ...params }),

  /** `notice`: disconnected here, but varys still has the grant. */
  disconnectVarys: (agent: string) => ipc("agent:disconnectVarys", { agent }),

  /** Gives varys Otter's relay, when that didn't happen on connecting. */
  varysRelay: (agent: string) => ipc("agent:varysRelay", { agent }),
};
