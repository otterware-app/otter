import type { FastMode, OpenClawModel, OpenClawSetup } from "./setup";

const DEFAULT = "default";
const NONE = "none";

const LEVELS: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  adaptive: "Adaptive",
  max: "Max",
  ultra: "Ultra",
};
const levelName = (id: string) => LEVELS[id] ?? id;

const FAST: { id: string; value: FastMode; name: string }[] = [
  { id: "standard", value: false, name: "Standard" },
  { id: "fast", value: true, name: "Fast" },
  { id: "auto", value: "auto", name: "Auto" },
  { id: "ultrafast", value: "ultrafast", name: "Ultrafast" },
];
const fastOf = (value: FastMode | null) => FAST.find((f) => f.value === (value ?? false))!;

export type Option = { id: string; name: string };

export type SetupChoice = {
  value: string;
  options: Option[];
  description?: string;
  pick: (value: string) => Partial<OpenClawSetup>;
};

interface SetupScope {
  setup: OpenClawSetup;
  defaults?: OpenClawSetup;
  models: OpenClawModel[];
  lone?: boolean;
}

const isShown = ({ setup, lone }: SetupScope, field: keyof OpenClawSetup): boolean =>
  !lone || setup[field] !== null;

const nameOf = (models: OpenClawModel[], id: string): string =>
  models.find((model) => model.id === id)?.name ?? id;

const unlisted = (models: OpenClawModel[], id: string | null): Option[] =>
  id && !models.some((model) => model.id === id) ? [{ id, name: id }] : [];

const defaultOption = (name: string): Option => ({ id: DEFAULT, name: `Default (${name})` });

const modelIdOf = ({ setup, defaults }: SetupScope): string | null =>
  setup.model ?? defaults?.model ?? null;

const modelOf = (scope: SetupScope): OpenClawModel | undefined =>
  scope.models.find((model) => model.id === modelIdOf(scope));

function modelChoice({ setup, defaults, models }: SetupScope): SetupChoice {
  const inherited = defaults?.model ? nameOf(models, defaults.model) : "none";
  return {
    value: setup.model ?? (defaults ? DEFAULT : ""),
    options: [
      ...(defaults ? [defaultOption(inherited)] : []),
      ...unlisted(models, setup.model),
      ...models,
    ],
    pick: (id) => ({ model: id === DEFAULT ? null : id }),
  };
}

function fallbacksDescription({ setup, defaults, models }: SetupScope): string {
  if (!defaults) return "Tried in order when the model is unavailable.";
  if (setup.fallbacks)
    return setup.fallbacks.length ? "Tried in order when its model is unavailable." : "None.";
  if (setup.model) return "None: with a model of its own, it falls back only to its own.";
  if (!defaults.fallbacks?.length) return "None, like the default.";
  return `The default's: ${defaults.fallbacks.map((id) => nameOf(models, id)).join(", ")}.`;
}

function fallbacksChoice(scope: SetupScope) {
  const { setup, defaults, models } = scope;
  const chain = setup.fallbacks ?? [];
  const modelId = modelIdOf(scope);
  return {
    chain,
    description: fallbacksDescription(scope),
    resettable: Boolean(defaults && setup.fallbacks),
    addable: models.filter((model) => model.id !== modelId && !chain.includes(model.id)),
    add: (id: string): Partial<OpenClawSetup> => ({ fallbacks: [...chain, id] }),
    remove: (id: string): Partial<OpenClawSetup> => ({
      fallbacks: chain.filter((fallback) => fallback !== id),
    }),
  };
}

function followedThinking(
  defaults: OpenClawSetup | undefined,
  model: OpenClawModel | undefined,
): Option {
  const automatic = model?.thinkingDefault ? levelName(model.thinkingDefault) : undefined;
  if (defaults)
    return defaultOption(
      defaults.thinking ? levelName(defaults.thinking) : (automatic ?? "Automatic"),
    );
  return { id: DEFAULT, name: automatic ? `Automatic (${automatic})` : "Automatic" };
}

function thinkingChoice(scope: SetupScope): SetupChoice | null {
  const { defaults } = scope;
  const { thinking } = scope.setup;
  const model = modelOf(scope);
  const levels = model?.thinkingLevels ?? [];
  if (!levels.length && !thinking) return null;
  const isUnlisted = thinking && !levels.some((level) => level.id === thinking);
  return {
    value: thinking ?? DEFAULT,
    description: defaults ? undefined : "How hard it thinks before it answers.",
    options: [
      followedThinking(defaults, model),
      ...(isUnlisted ? [{ id: thinking, name: levelName(thinking) }] : []),
      ...levels.map(({ id, label }) => ({ id, name: LEVELS[id] ?? label })),
    ],
    pick: (id) => ({ thinking: id === DEFAULT ? null : id }),
  };
}

function fastChoice(scope: SetupScope): SetupChoice | null {
  const { defaults } = scope;
  const { fast } = scope.setup;
  if (fast === null && modelOf(scope)?.fast === false) return null;
  const isInherited = fast === null && defaults !== undefined;
  return {
    value: isInherited ? DEFAULT : fastOf(fast).id,
    description: defaults
      ? undefined
      : "Faster replies, which cost more. Auto uses it for each reply's first minute.",
    options: [
      ...(defaults ? [defaultOption(fastOf(defaults.fast).name)] : []),
      ...FAST.filter(({ value }) => value !== "ultrafast" || fast === "ultrafast"),
    ],
    pick: (id) => ({ fast: id === DEFAULT ? null : FAST.find((f) => f.id === id)!.value }),
  };
}

function utilityModelName(models: OpenClawModel[], id: string | null): string {
  if (id === null) return "Automatic";
  return id === "" ? "None" : nameOf(models, id);
}

function utilityModelChoice({ setup, defaults, models }: SetupScope): SetupChoice {
  const { utilityModel } = setup;
  return {
    value: utilityModel === "" ? NONE : (utilityModel ?? DEFAULT),
    description: defaults
      ? undefined
      : "For small jobs: chat titles and progress notes. Automatic picks its provider's small model.",
    options: [
      defaults
        ? defaultOption(utilityModelName(models, defaults.utilityModel))
        : { id: DEFAULT, name: "Automatic" },
      { id: NONE, name: "None" },
      ...unlisted(models, utilityModel),
      ...models,
    ],
    pick: (id) => ({ utilityModel: id === DEFAULT ? null : id === NONE ? "" : id }),
  };
}

export function setupChoices(scope: SetupScope) {
  return {
    nameOf: (id: string) => nameOf(scope.models, id),
    model: isShown(scope, "model") ? modelChoice(scope) : null,
    fallbacks: isShown(scope, "fallbacks") ? fallbacksChoice(scope) : null,
    thinking: isShown(scope, "thinking") ? thinkingChoice(scope) : null,
    fast: isShown(scope, "fast") ? fastChoice(scope) : null,
    utilityModel: isShown(scope, "utilityModel") ? utilityModelChoice(scope) : null,
  };
}
