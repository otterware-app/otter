import { useState } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { Switch } from "@otter/ui/components/switch";
import { RUNTIME_MODE_OPTIONS } from "../pickers/runtime-modes";
import {
  modelKey,
  resetModelPrefs,
  setHidden,
  toggleAllHidden,
  toggleFavorite,
  useModelPrefs,
} from "../../client/model-prefs";
import { modelCapabilities, modelsList } from "../../client/model-picker";
import { shortcutText } from "@otter/otter-web/extension-kit/keybindings/keys";
import { AgentAvatar } from "../agent-providers";
import type { AgentSettingsProps } from "@otter/otter-web/extension-kit/extensions/types";
import { CopyButton } from "./agent-tokens-section";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { Button, IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { SettingsResetButton, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { DraftInput, Input } from "@otter/ui/components/input";
import type { ProviderModel, ProviderSnapshot, RuntimeMode } from "../../client/api";

export function ModelsSection({
  provider,
  onPick,
  selectedModel,
}: {
  provider: ProviderSnapshot;
  selectedModel: string;
  onPick?: (slug: string) => void;
}) {
  const { favorites, hidden } = useModelPrefs();
  const [filter, setFilter] = useState("");
  const models = provider.models;
  const {
    query,
    shown: visible,
    groupOf,
    isHidden: hiddenModel,
    favoriteCount,
    hiddenCount,
    allKeys,
    allHidden,
    customized,
  } = modelsList(provider, { favorites, hidden }, filter, selectedModel);

  return (
    <SettingsSection
      {...searchableSetting("agent-models")}
      headerAction={
        customized ? (
          <SettingsResetButton
            label={`${provider.name} models`}
            onClick={() => {
              onPick?.("");
              resetModelPrefs(provider.id);
            }}
          />
        ) : null
      }
      description={`Favorites and visibility are saved on this device.${
        onPick ? " Click a model to make it the default for new chats." : ""
      }`}
    >
      <div className="px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {models.length > 8 ? (
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter models"
              spellCheck={false}
              aria-label="Filter models"
              className="w-56 max-w-full"
            />
          ) : null}
          <div className="flex items-center gap-2">
            {models.length > 0 ? (
              <Button size="xs" variant="ghost-muted" onClick={() => toggleAllHidden(allKeys)}>
                {allHidden ? "Enable all" : "Disable all"}
              </Button>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {models.length} model{models.length === 1 ? "" : "s"}
              {favoriteCount > 0
                ? ` · ${favoriteCount} favorite${favoriteCount === 1 ? "" : "s"}`
                : ""}
              {hiddenCount > 0 ? ` · ${hiddenCount} hidden` : ""}
            </span>
          </div>
        </div>
        <div className="-mx-2 mt-2 max-h-72 overflow-y-auto">
          {visible.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              {query ? "No models match." : "No models reported for this provider yet."}
            </p>
          ) : null}
          {visible.map((m, index) => {
            const group = groupOf(m);
            const previous = visible[index - 1];
            const startsGroup = !previous || groupOf(previous) !== group;
            const separatesGroup = group === "hidden" || favoriteCount > 0;
            return (
              <div key={m.slug}>
                {startsGroup && separatesGroup ? (
                  <div
                    className={cn(
                      "px-2 pb-1.5 text-2xs text-muted-foreground",
                      index === 0 ? "pt-1" : "pt-5",
                    )}
                  >
                    {GROUP_LABELS[group]}
                  </div>
                ) : null}
                <ModelRow
                  model={m}
                  provider={provider}
                  hidden={hiddenModel(m)}
                  favorite={group === "favorite"}
                  onPick={onPick}
                />
              </div>
            );
          })}
        </div>
      </div>
    </SettingsSection>
  );
}

const GROUP_LABELS = { favorite: "Favorites", visible: "All", hidden: "Hidden from picker" };

function ModelRow({
  model,
  provider,
  hidden,
  favorite,
  onPick,
}: {
  model: ProviderModel;
  provider: ProviderSnapshot;
  hidden: boolean;
  favorite: boolean;
  onPick?: (slug: string) => void;
}) {
  const key = modelKey(provider.id, model.slug);
  const capabilities = modelCapabilities(model);
  return (
    <div
      data-model-slug={model.slug}
      className={cn(
        "grid h-8 grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-lg px-2 hover:bg-foreground/[0.04]",
        hidden && "opacity-50",
      )}
    >
      <IconButton
        label={favorite ? `Remove ${model.name} from favorites` : `Add ${model.name} to favorites`}
        title={favorite ? "Remove from favorites" : "Add to favorites"}
        size="icon-xs"
        className="size-5 rounded-sm"
        onClick={() => toggleFavorite(key)}
      >
        <StarIcon className={cn("size-3", favorite && "fill-current text-warning")} />
      </IconButton>
      <button
        type="button"
        disabled={!onPick}
        onClick={() => onPick?.(model.slug)}
        className="flex min-w-0 items-baseline gap-2 text-left enabled:cursor-pointer"
      >
        {model.avatar || model.emoji ? (
          <AgentAvatar id={provider.id} agent={model.slug} className="size-3.5 self-center" />
        ) : null}
        <ModelName model={model} hidden={hidden} />
        {model.slug === provider.model ? (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-foreground/80">
            <CheckIcon className="size-3" />
            default
          </span>
        ) : null}
      </button>
      <span className="text-2xs text-faint-foreground">
        {capabilities.length > 0 ? (
          <span className="hidden sm:inline">{capabilities.join(" · ")}</span>
        ) : null}
      </span>
      <span
        className="flex shrink-0 items-center"
        title={hidden ? "Hidden from the model picker" : "Shown in the model picker"}
      >
        <Switch
          checked={!hidden}
          onCheckedChange={(checked: boolean) => setHidden(key, !checked)}
          aria-label={`Show ${model.name} in the model picker`}
        />
      </span>
    </div>
  );
}

function ModelName({ model, hidden }: { model: ProviderModel; hidden: boolean }) {
  const { name, slug, subProvider } = model;
  return (
    <>
      <span
        className={cn("truncate text-xs", hidden ? "text-muted-foreground" : "text-foreground/90")}
      >
        {name}
      </span>
      {subProvider ? (
        <span className="truncate text-2xs text-faint-foreground">{subProvider}</span>
      ) : slug && slug !== name ? (
        <code className="truncate font-mono text-2xs text-faint-foreground">{slug}</code>
      ) : null}
    </>
  );
}

export function Command({ value }: { value: string }) {
  return (
    <div className="mt-2 mb-1.5 flex items-start gap-2 rounded-lg bg-input/40 py-1.5 pr-1 pl-3">
      <code className="min-w-0 flex-1 py-0.5 font-mono text-xs break-all select-all">{value}</code>
      <CopyButton value={value} label="Copy command" />
    </div>
  );
}

export type LocalAgentRuntime = {
  name: string;
  binary: string;
  home: { title: string; description: string; placeholder: string };
  launchArgs: string | null;
};

type LocalAgentSettingsValues = {
  binaryPath: string;
  homePath: string;
  launchArgs?: string;
  runtimeMode: RuntimeMode;
  model: string;
};

export function LocalAgentSettings({
  runtime: meta,
  provider,
  update,
}: AgentSettingsProps & { runtime: LocalAgentRuntime }) {
  const settings = provider.settings as AgentSettingsProps["provider"]["settings"] &
    LocalAgentSettingsValues;
  const set = (patch: Record<string, string>) => update({ [provider.id]: patch });
  return (
    <>
      <SettingsSection title="Runtime">
        <SettingsRow
          {...searchableSetting("agent-binary-path")}
          resetAction={
            settings.binaryPath ? (
              <SettingsResetButton
                label={`${meta.name} binary path`}
                onClick={() => set({ binaryPath: "" })}
              />
            ) : null
          }
          description={`Path to the ${meta.name} binary. Empty uses \`${meta.binary}\` from your shell's PATH.`}
          control={
            <DraftInput
              value={settings.binaryPath}
              onCommit={(binaryPath) => set({ binaryPath })}
              placeholder={meta.binary}
              aria-label={`${meta.name} binary path`}
              className="font-mono @min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          title={meta.home.title}
          resetAction={
            settings.homePath ? (
              <SettingsResetButton label={meta.home.title} onClick={() => set({ homePath: "" })} />
            ) : null
          }
          description={meta.home.description}
          control={
            <DraftInput
              value={settings.homePath}
              onCommit={(homePath) => set({ homePath })}
              placeholder={meta.home.placeholder}
              aria-label={meta.home.title}
              className="font-mono @min-[32rem]/settings-row:w-56"
            />
          }
        />
        {meta.launchArgs ? (
          <SettingsRow
            title="Launch arguments"
            resetAction={
              settings.launchArgs ? (
                <SettingsResetButton
                  label="launch arguments"
                  onClick={() => set({ launchArgs: "" })}
                />
              ) : null
            }
            description={meta.launchArgs}
            control={
              <DraftInput
                value={settings.launchArgs ?? ""}
                onCommit={(launchArgs) => set({ launchArgs })}
                placeholder="e.g. -c key=value"
                aria-label={`${meta.name} launch arguments`}
                className="font-mono @min-[32rem]/settings-row:w-56"
              />
            }
          />
        ) : null}
        <SettingsRow
          {...searchableSetting("agent-access")}
          resetAction={
            settings.runtimeMode !== "full-access" ? (
              <SettingsResetButton
                label={`${meta.name} access`}
                onClick={() => set({ runtimeMode: "full-access" })}
              />
            ) : null
          }
          description={`Default for new turns; also switchable from the composer (${shortcutText("mod+shift+a")}).`}
          control={
            <Select
              items={RUNTIME_MODE_OPTIONS}
              value={settings.runtimeMode}
              onValueChange={(value) => {
                if (value) set({ runtimeMode: value });
              }}
            >
              <SelectTrigger variant="pill" aria-label={`${meta.name} access`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RUNTIME_MODE_OPTIONS.map((mode) => (
                  <SelectItem key={mode.value} value={mode.value}>
                    {mode.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsSection>
      <ModelsSection
        provider={provider}
        selectedModel={settings.model}
        onPick={(model) => set({ model })}
      />
    </>
  );
}
