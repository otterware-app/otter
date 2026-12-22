import * as S from "effect/Schema";
import * as Option from "effect/Option";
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

const model = S.Struct({
  model: S.String,
  displayName: S.optional(S.String).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  isDefault: S.Boolean.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(false))),
    S.withDecodingDefault(Effect.succeed(false)),
  ),
  hidden: S.Boolean.pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(false))),
    S.withDecodingDefault(Effect.succeed(false)),
  ),
  supportedReasoningEfforts: S.Array(S.Struct({ reasoningEffort: S.String })).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
  defaultReasoningEffort: S.optional(S.String).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  serviceTiers: S.Array(
    S.Struct({
      id: S.String,
      name: S.String,
      description: S.optional(S.String).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    }),
  ).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
  additionalSpeedTiers: S.Array(S.String).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
    S.withDecodingDefaultType(Effect.sync(() => [])),
  ),
  defaultServiceTier: S.optional(S.NullOr(S.String)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(null))),
  ),
});
type RawModel = typeof model.Type;
const modelPage = S.Struct({
  data: S.Array(model),
  nextCursor: S.NullOr(S.String).pipe(S.withDecodingDefault(Effect.succeed(null))),
});
const readModelPage = S.decodeUnknownEffect(modelPage);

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
    const page: { data: readonly RawModel[]; nextCursor: string | null } = yield* server.request(
      "model/list",
      cursor ? { cursor } : {},
      PROBE_TIMEOUT_MS,
      readModelPage,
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
