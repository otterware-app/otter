import type { AgentAccess } from "@otter/contracts/agent-tokens";
import type { DesktopBackendCalls } from "@otter/contracts/operations";
import { type Operations, selectedAttachmentBytes, syncAllAccounts } from "@otter/core";
import { attempt } from "@otter/shared/effects";

import {
  addAgent,
  listAgents,
  removeAgent,
  setAgentAccess,
} from "../services/agent/connected-agents.ts";
import { serverUrl } from "../services/agent/mcp-server.ts";

export const backendOperations = {
  "desktop:syncAll": () =>
    attempt(async () => {
      await syncAllAccounts({ force: true });
      return { ok: true as const };
    }),

  "desktop:attachmentBytes": (params) =>
    attempt(() => {
      const { accountId, messageId, attachmentId } = params ?? {};
      if (
        typeof accountId !== "string" ||
        typeof messageId !== "string" ||
        typeof attachmentId !== "string"
      )
        throw new Error("Missing attachment details.");
      return selectedAttachmentBytes({ accountId, messageId, attachmentId });
    }),

  "mcp:listAgents": () =>
    attempt(async () => ({
      url: await serverUrl(),
      tokens: await listAgents(),
    })),

  "mcp:addAgent": (params) =>
    attempt(() => {
      const name = typeof params?.name === "string" ? params.name.trim() : "";
      if (!name) throw new Error("Name the agent.");
      return addAgent(name.slice(0, 80), access(params.access));
    }),

  "mcp:setAgentAccess": (params) =>
    attempt(() => setAgentAccess(agentId(params?.id), access(params?.access))),

  "mcp:removeAgent": (params) => attempt(() => removeAgent(agentId(params?.id))),
} satisfies Operations<DesktopBackendCalls>;

function agentId(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("Missing agent id.");
  return value;
}

function access(value: unknown): AgentAccess {
  if (value === "read-only" || value === "safe" || value === "full-access") return value;
  throw new Error("Unknown access.");
}
