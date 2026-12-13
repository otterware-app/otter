import type { ProvidersState } from "@otter/contracts/agent-model";

import type { OpenClawChange, OpenClawModels } from "./setup.ts";

export interface OpenClawCalls {
  "agent:connectOpenClaw"(
    params: { agent: string } & ({ code: string } | { url: string; token: string }),
  ): ProvidersState;
  "agent:allowOpenClawFullAccess"(params: { agent: string }): ProvidersState;
  "agent:allowOpenClawOwner"(params: { agent: string }): ProvidersState;
  "agent:openClawModels"(params: { agent: string }): OpenClawModels | null;
  "agent:changeOpenClaw"(params: {
    agent: string;
    gatewayAgent: string | null;
    change: OpenClawChange;
  }): void;
}
