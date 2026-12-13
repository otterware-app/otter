import { agentClientFor } from "@otter/extension-agents/client/agent-client";
import type { OpenClawChange } from "../shared/setup";
import type { OpenClawCalls } from "./operations.ts";

const ipc = agentClientFor<OpenClawCalls>();

export const openClawApi = {
  connectOpenClaw: (agent: string, params: { code: string } | { url: string; token: string }) =>
    ipc("agent:connectOpenClaw", { ...params, agent }),

  agentAllowOpenClawFullAccess: (agent: string) => ipc("agent:allowOpenClawFullAccess", { agent }),

  agentAllowOpenClawOwner: (agent: string) => ipc("agent:allowOpenClawOwner", { agent }),

  models: (agent: string) => ipc("agent:openClawModels", { agent }),

  /** The gateway's defaults (`gatewayAgent` null), or its agent `gatewayAgent`. */
  change: (agent: string, gatewayAgent: string | null, change: OpenClawChange) =>
    ipc("agent:changeOpenClaw", { agent, gatewayAgent, change }),
};
