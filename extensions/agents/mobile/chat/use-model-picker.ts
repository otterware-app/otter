import { isProviderUsable, useSetProvidersState } from "../../client/agent-providers.ts";
import type { AgentSettingsPatch, ProviderModel, ProviderSnapshot } from "../../client/api.ts";
import { useChats } from "../../client/chat-store.ts";
import { agentPick, composerControls } from "../../client/composer.ts";
import {
  agentItems,
  pickerModels,
  searchAgentItems,
  type AgentItem,
} from "../../client/model-picker.ts";
import { modelKey, useModelPrefs } from "../../client/model-prefs.ts";
import { host } from "@otter/client/host";
import { haptics } from "@otter/ui-native/haptics";

import { agentTraits } from "@otter/otter-agents-mobile/extension-kit/agents/registry";
import { useScreenFocus } from "@otter/otter-agents-mobile/extension-kit/frame/use-screen-focus";
import { useChatAgent } from "./chat-agent.ts";
import { saveModelSettings } from "./model-settings.ts";

export function useModelPicker(id: string, query: string) {
  const chat = useChatAgent(id);
  const state = chat.state;
  const setState = useSetProvidersState();
  const prefs = useModelPrefs();
  const current = chat.provider;
  const controls = composerControls(current, chat.traits);
  const subAgents = (kind: string) => Boolean(agentTraits(kind)?.subAgents);
  const kindName = (kind: string) => state?.kinds.find((k) => k.kind === kind)?.name ?? kind;
  const owner = useChats((s) => s.owner);
  const focus = useScreenFocus();
  const update = (patch: AgentSettingsPatch) => {
    if (!owner || !focus.current) return;
    void saveModelSettings(owner, patch).then(
      (state) => {
        if (state) setState(state);
      },
      () => {
        if (owner === useChats.getState().owner)
          host().notice({ tone: "error", title: "Couldn't save agent settings" });
      },
    );
  };
  const pickAgent = (item: AgentItem) => {
    if (!chat.blank) return;
    haptics.tap();
    update(agentPick(item.provider.id, item.agent));
  };
  const pickModel = (provider: ProviderSnapshot, model: ProviderModel) => {
    haptics.tap();
    update({
      ...(chat.blank ? agentPick(provider.id, null) : {}),
      [provider.id]: { model: model.slug },
    });
  };

  const offered = chat.blank ? (state?.providers ?? []) : current ? [current] : [];
  const items = searchAgentItems(agentItems(offered, subAgents, kindName), query).filter(
    (item) => chat.blank || item.agent === null || item.agent === chat.gatewayAgent,
  );
  const choosable = (p: ProviderSnapshot) =>
    isProviderUsable(p) && !subAgents(p.kind) && p.models.length > 1;
  const favorites = offered.filter(choosable).flatMap((p) =>
    pickerModels(p, prefs, query)
      .filter((m) => prefs.favorites.includes(modelKey(p.id, m.slug)))
      .map((model) => ({ provider: p, model })),
  );
  const models = current && controls.pickModels ? pickerModels(current, prefs, query) : [];
  const groups = new Map<string, ProviderModel[]>();
  for (const model of models) {
    const group = model.subProvider ?? "";
    const rows = groups.get(group);
    if (rows) rows.push(model);
    else groups.set(group, [model]);
  }
  return {
    chat,
    current,
    controls,
    prefs,
    items,
    favorites,
    groups,
    offered: offered.length > 0,
    pickAgent,
    pickModel,
    update,
  };
}
