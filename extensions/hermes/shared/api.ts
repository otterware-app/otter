import { agentClientFor } from "@otter/extension-agents/client/agent-client";

import type { HermesCalls } from "./operations.ts";

const ipc = agentClientFor<HermesCalls>();

export const hermesApi = {
  connectHermes: (params: { agent: string; baseUrl: string; apiKey: string }) =>
    ipc("agent:connectHermes", params),
};
