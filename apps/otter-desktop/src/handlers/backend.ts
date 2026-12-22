import * as Effect from "effect/Effect";
import type { AgentAccess } from "@otter/contracts/agent-tokens";
import type { DesktopBackendCalls } from "@otter/contracts/operations";
import { type Operations, selectedAttachmentBytes, syncAllAccounts } from "@otter/core";
import { evaluate } from "@otter/shared/effects";

import {
  addAgent,
  listAgents,
  removeAgent,
  setAgentAccess,
} from "../services/agent/connected-agents.ts";
import { serverUrl } from "../services/agent/mcp-server.ts";

export const backendOperations = {
  "desktop:syncAll": () =>
    syncAllAccounts({ force: true }).pipe(Effect.uninterruptible, Effect.as({ ok: true as const })),

  "desktop:attachmentBytes": (params) =>
    Effect.gen(function* () {
      const { accountId, messageId, attachmentId } = params ?? {};
      if (
        typeof accountId !== "string" ||
        typeof messageId !== "string" ||
        typeof attachmentId !== "string"
      )
        return yield* Effect.fail(new Error("Missing attachment details."));
      return yield* selectedAttachmentBytes({ accountId, messageId, attachmentId });
    }),

  "mcp:listAgents": () =>
    Effect.gen(function* () {
      return { url: yield* serverUrl, tokens: yield* listAgents };
    }),

  "mcp:addAgent": (params) =>
    Effect.gen(function* () {
      const name = typeof params?.name === "string" ? params.name.trim() : "";
      if (!name) return yield* Effect.fail(new Error("Name the agent."));
      return yield* addAgent(name.slice(0, 80), yield* evaluate(() => access(params.access)));
    }),

  "mcp:setAgentAccess": (params) =>
    evaluate(() => setAgentAccess(agentId(params?.id), access(params?.access))).pipe(
      Effect.flatten,
    ),

  "mcp:removeAgent": (params) =>
    evaluate(() => agentId(params?.id)).pipe(Effect.flatMap(removeAgent)),
} satisfies Operations<DesktopBackendCalls>;

function agentId(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("Missing agent id.");
  return value;
}

function access(value: unknown): AgentAccess {
  if (value === "read-only" || value === "safe" || value === "full-access") return value;
  throw new Error("Unknown access.");
}
