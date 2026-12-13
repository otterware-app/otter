import type { AgentTraits } from "@otter/contracts/agent-model";

export const traits = {
  missing: { headline: "Not connected" },
  serverApprovals: true,
  mailReader: "gog",
} satisfies AgentTraits;
