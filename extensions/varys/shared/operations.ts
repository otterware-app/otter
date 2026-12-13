import type { ProvidersState } from "@otter/contracts/agent-model";

export interface VarysCalls {
  "agent:connectVarys"(
    params: { agent: string } & ({ link: string } | { address: string; code: string }),
  ): ProvidersState;
  "agent:disconnectVarys"(params: { agent: string }): { state: ProvidersState; notice?: string };
  "agent:varysRelay"(params: { agent: string }): ProvidersState;
}
