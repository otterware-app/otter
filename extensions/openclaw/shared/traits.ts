import type { AgentTraits } from "@otter/contracts/agent-model";

export const traits = {
  missing: { headline: "Not connected" },
  connectedAs: true,
  serverApprovals: true,
  mailReader: "gog",
  ownModelSettings: true,
  subAgents: true,
} satisfies AgentTraits;
