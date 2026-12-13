import type { ProvidersState } from "@otter/contracts/agent-model";

export interface HermesCalls {
  "agent:connectHermes"(params: { agent: string; baseUrl: string; apiKey: string }): ProvidersState;
}
