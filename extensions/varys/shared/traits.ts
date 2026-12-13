import type { AgentTraits } from "@otter/contracts/agent-model";

export const traits = {
  missing: { headline: "Not connected" },
  serverApprovals: true,
  mailReader: "your mail connection",
} satisfies AgentTraits;
