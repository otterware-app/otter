import { z } from "zod";
import * as Effect from "effect/Effect";
import { CodexAppServer } from "./codex-app-server.ts";
import type { ProviderModel, ProviderModelOption } from "@otter/core/extension-kit";
import { type CodexSettings } from "./settings.ts";
import { PROBE_TIMEOUT_MS } from "./timeouts.ts";

export function planLabel(plan: string | null | undefined): string {
  if (!plan || plan === "unknown") return "ChatGPT";
  return `ChatGPT ${plan.charAt(0).toUpperCase()}${plan.slice(1).replace(/_/g, " ")}`;
}

const REASONING_EFFORT_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};

export const DEFAULT_SERVICE_TIER = "default";

const model = z.object({
  model: z.string(),
  displayName: z.string().optional().catch(undefined),
  isDefault: z.boolean().catch(false),
  hidden: z.boolean().catch(false),
  supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).catch([]),
  defaultReasoningEffort: z.string().optional().catch(undefined),
  serviceTiers: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional().catch(undefined),
      }),
    )
    .catch([]),
  additionalSpeedTiers: z.array(z.string()).catch([]),
  defaultServiceTier: z.string().nullish().catch(null),
});
type RawModel = z.infer<typeof model>;
const modelPage = z.object({
  data: model.array(),
  nextCursor: z.string().nullable().default(null),
});

function modelOptions(m: RawModel): ProviderModelOption[] {
  const options: ProviderModelOption[] = [];
  const efforts = m.supportedReasoningEfforts ?? [];
  if (efforts.length > 0) {
    options.push({
      id: "reasoningEffort",
      label: "Reasoning",
      choices: efforts.map(({ reasoningEffort }) => ({
        id: reasoningEffort,
        label: REASONING_EFFORT_LABELS[reasoningEffort] ?? reasoningEffort,
        ...(reasoningEffort === m.defaultReasoningEffort ? { isDefault: true } : {}),
      })),
    });
  }
  const tiers =
    m.serviceTiers && m.serviceTiers.length > 0
      ? m.serviceTiers
      : (m.additionalSpeedTiers ?? []).map((id) => ({
          id,
          name: id === "fast" ? "Fast" : id,
          description: "",
        }));
  if (tiers.length > 0) {
    const defaultTier = tiers.some((t) => t.id === m.defaultServiceTier)
      ? m.defaultServiceTier
      : DEFAULT_SERVICE_TIER;
    options.push({
      id: "serviceTier",
      label: "Service Tier",
      choices: [
        {
          id: DEFAULT_SERVICE_TIER,
          label: "Standard",
          ...(defaultTier === DEFAULT_SERVICE_TIER ? { isDefault: true } : {}),
        },
        ...tiers.map((t) => ({
          id: t.id,
          label: t.name,
          ...(t.description ? { description: t.description } : {}),
          ...(defaultTier === t.id ? { isDefault: true } : {}),
        })),
      ],
    });
  }
  return options;
}

export const listModels = Effect.fnUntraced(function* (server: CodexAppServer) {
  const models: ProviderModel[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: RawModel[]; nextCursor: string | null } = yield* server.request(
      "model/list",
      cursor ? { cursor } : {},
      PROBE_TIMEOUT_MS,
      modelPage,
    );
    for (const m of page.data) {
      if (m.hidden) continue;
      models.push({
        slug: m.model,
        name: m.displayName || m.model,
        ...(m.isDefault ? { isDefault: true } : {}),
        options: modelOptions(m),
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return models;
});

/**
 * Effort + tier for a turn. Both persist on the thread once sent, so the
 * effort is always explicit (the model's default when unset); the tier only
 * applies to this turn and is omitted for standard speed.
 */
export function turnOptions(codex: CodexSettings, models: ProviderModel[]): Record<string, string> {
  const model =
    models.find((m) => m.slug === codex.model) ?? models.find((m) => m.isDefault) ?? models[0];
  const choices = (id: ProviderModelOption["id"]) =>
    model?.options?.find((o) => o.id === id)?.choices ?? [];
  const efforts = choices("reasoningEffort");
  const effort =
    efforts.find((c) => c.id === codex.reasoningEffort)?.id ?? efforts.find((c) => c.isDefault)?.id;
  const tier = choices("serviceTier").find((c) => c.id === codex.serviceTier)?.id;
  return {
    ...(effort ? { effort } : {}),
    ...(tier && tier !== DEFAULT_SERVICE_TIER ? { serviceTierForTurn: tier } : {}),
  };
}
