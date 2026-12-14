import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import type { ReactNode } from "react";
import { ModelPicker } from "../pickers/model-picker";
import { RuntimeModePicker } from "../pickers/runtime-mode-picker";
import { TraitsPicker } from "../pickers/traits-picker";
import { composerControls } from "../../client/composer.ts";
import { cn } from "@otter/ui/lib/utils";
import type { AgentSettingsPatch } from "../../client/api.ts";
import type { ChatProvider } from "../../client/agent-providers.ts";

export function AgentControls({
  chat,
  agentPicker,
  focusComposer,
  updateSettings,
}: {
  chat: ChatProvider;
  agentPicker: ReactNode;
  focusComposer: () => void;
  updateSettings: (patch: AgentSettingsPatch) => void;
}) {
  const { provider } = chat;
  const agentId = chat.id ?? "";

  const { runtimeMode, runtimeModes, pickModels, traitOptions, traitValues } = composerControls(
    provider,
    agentContribution(provider?.kind ?? ""),
  );
  return (
    <>
      <div className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {agentPicker}
        {runtimeMode ? (
          <RuntimeModePicker
            returnFocus={focusComposer}
            value={runtimeMode}
            modes={runtimeModes}
            onChange={(mode) => {
              updateSettings({
                [agentId]: { runtimeMode: mode },
              });
            }}
          />
        ) : null}
      </div>
      {provider && (pickModels || traitOptions.length > 0) ? (
        <div className="ms-auto flex min-w-0 shrink items-center rounded-pill hover:bg-accent-surface has-data-popup-open:bg-accent-surface">
          {pickModels ? (
            <ModelPicker
              key={agentId}
              provider={provider}
              onPick={(model) => updateSettings({ [agentId]: { model } })}
              returnFocus={focusComposer}
              chevron={traitOptions.length === 0}
              className={cn(
                "hover:bg-transparent data-popup-open:bg-transparent",
                traitOptions.length > 0 && "pe-1",
              )}
            />
          ) : null}
          {traitOptions.length > 0 ? (
            <TraitsPicker
              returnFocus={focusComposer}
              options={traitOptions}
              values={traitValues}
              className="shrink-0 ps-1 hover:bg-transparent data-popup-open:bg-transparent"
              onChange={(id, value) => {
                updateSettings({ [agentId]: { [id]: value } });
              }}
            />
          ) : null}
        </div>
      ) : (
        <span className="ms-auto" />
      )}
    </>
  );
}
