import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import { AgentPicker } from "../pickers/agent-picker";
import { ModelPicker } from "../pickers/model-picker";
import { RuntimeModePicker } from "../pickers/runtime-mode-picker";
import { TraitsPicker } from "../pickers/traits-picker";
import { agentPick, composerControls } from "../../client/composer.ts";
import { type Conversation } from "../../client/chat-store.ts";
import { cn } from "@otter/ui/lib/utils";
import type { AgentSettingsPatch, AgentId } from "../../client/api.ts";
import { openClawAgentId, type ChatProvider } from "../../client/agent-providers.ts";

export function AgentControls({
  chat,
  convo,
  focusComposer,
  updateSettings,
}: {
  chat: ChatProvider;
  convo?: Conversation;
  focusComposer: () => void;
  updateSettings: (patch: AgentSettingsPatch) => void;
}) {
  const { provider } = chat;
  const agentId = chat.id ?? "";
  const pickAgent = (id: AgentId, gatewayAgent: string | null) =>
    updateSettings(agentPick(id, gatewayAgent));

  const { runtimeMode, runtimeModes, pickModels, traitOptions, traitValues } = composerControls(
    provider,
    agentContribution(provider?.kind ?? ""),
  );
  return (
    <>
      <div className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <AgentPicker
          providers={chat.state?.providers ?? []}
          active={provider}
          agent={convo && convo.turns.length > 0 ? openClawAgentId(convo.sessionId) : null}
          locked={Boolean(convo && convo.turns.length > 0)}
          onPick={pickAgent}
          returnFocus={focusComposer}
        />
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
