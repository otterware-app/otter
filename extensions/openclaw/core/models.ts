import { readableRows } from "./rows.ts";
import { read, gatewayAgentSchema, type GatewayAgent, type Request } from "./gateway.ts";
import { z } from "zod";
import * as Effect from "effect/Effect";
import type { TaskModel } from "@otter/contracts/scheduled";

import type { OpenClawSetup, OpenClawModels, OpenClawChange } from "../shared/setup.ts";

const optionalString = z.string().optional().catch(undefined);

const modelChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  available: z.boolean().optional().catch(undefined),
  thinkingLevels: readableRows(z.object({ id: z.string(), label: z.string() }))
    .optional()
    .catch(undefined),
  thinkingDefault: optionalString,
  supportsFastMode: z.boolean().optional().catch(undefined),
});
type ModelChoice = z.infer<typeof modelChoiceSchema>;

const modelConfigSchema = z.union([
  z.string(),
  z.object({
    primary: z.string().nullish(),
    fallbacks: z.array(z.string()).optional().catch(undefined),
  }),
]);
type ModelConfig = z.infer<typeof modelConfigSchema> | undefined;
const setupConfigSchema = z.object({
  model: modelConfigSchema.optional().catch(undefined),
  thinkingDefault: optionalString,
  fastModeDefault: z
    .union([z.boolean(), z.enum(["auto", "ultrafast"])])
    .optional()
    .catch(undefined),
  utilityModel: optionalString,
});
type SetupConfig = z.infer<typeof setupConfigSchema>;

const agentsConfigSchema = z.object({
  defaults: setupConfigSchema.optional().catch(undefined),
  entries: z
    .record(z.string(), setupConfigSchema.optional().catch(undefined))
    .optional()
    .catch(undefined),
});

const MAX_AVATAR_LENGTH = 512_000;

export function agentAvatar(agent: GatewayAgent): string | undefined {
  const url = agent.identity?.avatarUrl;
  if (!url || url.length > MAX_AVATAR_LENGTH) return undefined;
  return /^(https:|data:image\/)/i.test(url) ? url : undefined;
}

const catalog = Effect.fnUntraced(function* (
  request: Request,
  agentId?: string,
): Effect.fn.Return<ModelChoice[], Error> {
  const { models } = yield* request("models.list", {
    ...(agentId ? { agentId } : {}),
    view: "default",
  }).pipe(read(z.object({ models: readableRows(modelChoiceSchema).optional().catch(undefined) })));
  return (models ?? []).filter((m) => m.available !== false);
});

const ref = (m: ModelChoice) => `${m.provider}/${m.id}`;

/** The models the gateway offers, as `provider/model`: what its config and its jobs name. */
export const gatewayModels = Effect.fnUntraced(function* (
  request: Request,
  agentId?: string,
): Effect.fn.Return<TaskModel[], Error> {
  return (yield* catalog(request, agentId)).map((m) => ({ id: ref(m), name: m.name }));
});

function setupOf(config: SetupConfig | undefined): OpenClawSetup {
  const model = config?.model;
  return {
    model: (typeof model === "string" ? model : model?.primary) || null,
    fallbacks: typeof model === "object" && Array.isArray(model.fallbacks) ? model.fallbacks : null,
    thinking: config?.thinkingDefault || null,
    fast: config?.fastModeDefault ?? null,
    utilityModel: config?.utilityModel ?? null,
  };
}

const readConfig = (request: Request) =>
  request("config.get", {}).pipe(
    read(
      z.object({
        hash: z.string(),
        sourceConfig: z
          .object({ agents: agentsConfigSchema.optional().catch(undefined) })
          .optional()
          .catch(undefined),
      }),
    ),
  );

const patchAgents = (
  request: Request,
  baseHash: string,
  agents: unknown,
  note: string,
  replacePaths?: string[],
) =>
  request("config.patch", {
    raw: JSON.stringify({ agents }),
    baseHash,
    note,
    ...(replacePaths ? { replacePaths } : {}),
  });

export const openClawModels = Effect.fnUntraced(function* (
  request: Request,
): Effect.fn.Return<OpenClawModels, Error> {
  const [{ sourceConfig }, { agents }, models] = yield* Effect.all(
    [
      readConfig(request),
      request("agents.list", {}).pipe(
        read(z.object({ agents: readableRows(gatewayAgentSchema).optional().catch(undefined) })),
      ),
      catalog(request),
    ],
    { concurrency: "unbounded" },
  );
  const config = sourceConfig?.agents;
  return {
    defaults: setupOf(config?.defaults),
    agents: (agents ?? []).map((agent) => ({
      id: agent.id,
      name: agent.identity?.name ?? agent.name ?? agent.id,
      avatar: agentAvatar(agent) ?? null,
      emoji: agent.identity?.emoji ?? null,
      ...setupOf(config?.entries?.[agent.id]),
    })),
    models: models.map((m) => ({
      id: ref(m),
      name: m.name,
      thinkingLevels: m.thinkingLevels ?? [],
      thinkingDefault: m.thinkingDefault ?? null,
      fast: m.supportsFastMode !== false,
    })),
  };
});

/**
 * The config's `model` after a change to its primary or its fallbacks, as a merge patch: the part
 * not changed stays. An agent with a primary of its own has no fallbacks but its own.
 */
function modelPatch(own: ModelConfig, change: Partial<OpenClawSetup>): unknown {
  if ("model" in change) {
    if (change.model) return { primary: change.model };
    return typeof own === "object" && Array.isArray(own.fallbacks) ? { primary: null } : null;
  }
  const fallbacks = change.fallbacks ?? null;
  if (typeof own === "string") return fallbacks ? { primary: own, fallbacks } : undefined;
  if (!fallbacks && !own?.primary) return own ? null : undefined;
  return { fallbacks };
}

/** Changes the gateway's defaults, or one agent's own, against the config it read. */
export const changeOpenClawSetup = Effect.fnUntraced(function* (
  request: Request,
  agentId: string | null,
  change: Partial<OpenClawSetup>,
): Effect.fn.Return<void, Error> {
  if (!agentId && "model" in change && !change.model)
    return yield* Effect.fail(new Error("Choose a model."));
  const { hash, sourceConfig } = yield* readConfig(request);
  const config = sourceConfig?.agents;
  const own = (agentId ? config?.entries?.[agentId] : config?.defaults)?.model;
  const patch = {
    ...("model" in change || "fallbacks" in change ? { model: modelPatch(own, change) } : {}),
    ...("thinking" in change ? { thinkingDefault: change.thinking } : {}),
    ...("fast" in change ? { fastModeDefault: change.fast } : {}),
    ...("utilityModel" in change ? { utilityModel: change.utilityModel } : {}),
  };
  if (Object.values(patch).every((v) => v === undefined)) return;
  yield* patchAgents(
    request,
    hash,
    agentId ? { entries: { [agentId]: patch } } : { defaults: patch },
    agentId ? `Otter: ${agentId}'s settings` : "Otter: the defaults",
    // Without it the gateway refuses a patch that takes models out of the list.
    "fallbacks" in change
      ? [`agents.${agentId ? `entries.${agentId}` : "defaults"}.model.fallbacks`]
      : undefined,
  );
});

/** agents.update takes only an agent the config lists, which a gateway's only agent may not be. */
const listAgent = Effect.fnUntraced(function* (
  request: Request,
  agentId: string,
): Effect.fn.Return<void, Error> {
  const { hash, sourceConfig } = yield* readConfig(request);
  if (sourceConfig?.agents?.entries?.[agentId]) return;
  yield* patchAgents(request, hash, { entries: { [agentId]: {} } }, `Otter: ${agentId}`);
});

// A picture as OpenClaw writes it in IDENTITY.md; the template's empty one is "- **Avatar:**".
const AVATAR_LINE = /^- (?:\*\*Avatar:\*\*|Avatar:)[ \t]+\S.*$/m;

/**
 * Renames an agent, or changes its picture, through agents.update: it writes them to the agent's
 * IDENTITY.md too, which is how the agent knows its name, and which its prompt carries on every
 * turn, picture included. agents.update can't clear a picture: that patches the config and takes
 * the line out of IDENTITY.md.
 */
export const setOpenClawIdentity = Effect.fnUntraced(function* (
  request: Request,
  agentId: string,
  identity: { name: string } | { avatar: string | null },
): Effect.fn.Return<void, Error> {
  if (!("avatar" in identity) || identity.avatar) {
    yield* listAgent(request, agentId);
    yield* request("agents.update", { agentId, ...identity });
    return;
  }
  const { hash } = yield* readConfig(request);
  yield* patchAgents(
    request,
    hash,
    { entries: { [agentId]: { identity: { avatar: null } } } },
    `Otter: ${agentId}'s picture`,
  );
  const { file } = yield* request("agents.files.get", { agentId, name: "IDENTITY.md" }).pipe(
    read(
      z.object({
        file: z.object({
          content: optionalString,
          hash: optionalString,
        }),
      }),
    ),
  );
  if (!file.content || !AVATAR_LINE.test(file.content)) return;
  yield* request("agents.files.set", {
    agentId,
    name: "IDENTITY.md",
    content: file.content.replace(AVATAR_LINE, "- **Avatar:**"),
    ...(file.hash ? { expectedHash: file.hash } : {}),
  });
});

export const changeOpenClaw = Effect.fnUntraced(function* (
  request: Request,
  agentId: string | null,
  { name, avatar, ...setup }: OpenClawChange,
): Effect.fn.Return<void, Error> {
  if (agentId && name) yield* setOpenClawIdentity(request, agentId, { name });
  if (agentId && avatar !== undefined) yield* setOpenClawIdentity(request, agentId, { avatar });
  if (Object.keys(setup).length) yield* changeOpenClawSetup(request, agentId, setup);
});
