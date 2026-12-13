import { listConnections } from "@otter/runtime/connections/operations";
import type { AgentTool } from "@otter/runtime/tools";

export const listConnectionsTool: AgentTool = {
  name: "list_connections",
  title: "List connections",
  description:
    "The services connected to Otter, what each sign-in grants, which resources are enabled and what still needs the user's permission in Settings.",
  input: { type: "object", properties: {} },
  readOnly: true,
  run: () => listConnections("agent"),
};
