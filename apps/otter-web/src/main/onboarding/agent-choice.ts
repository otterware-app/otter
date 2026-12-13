import { isProviderUsable } from "@otter/extension-agents/client/agent-providers";
import { agentApi, type ProvidersState } from "@otter/extension-agents/client/api";
import { toast } from "@otter/ui/components/toast";

export type AgentChoice = {
  adding: boolean;
  connecting: { id: string; complete: () => void } | null;
};

export function agentChoices(
  ownsState: () => boolean,
  commit: (state: ProvidersState) => void,
  render: (choice: AgentChoice) => void,
) {
  let visible = false;
  const current = () => visible && ownsState();
  function mount() {
    visible = true;
    return () => {
      visible = false;
    };
  }

  let adding = false;
  let connecting: AgentChoice["connecting"] = null;
  let revision = 0;

  async function pick(id: string) {
    if (!current() || adding) return;
    const request = ++revision;
    if (connecting) {
      connecting = null;
      render({ connecting, adding });
    }
    try {
      const state = await agentApi.updateSettings({ selected: id });
      if (current() && revision === request) commit(state);
    } catch (error) {
      if (current() && revision === request)
        toast.error("Could not save", { description: String(error) });
    }
  }

  function toggle(id: string) {
    if (!current() || adding) return;
    const request = ++revision;
    connecting =
      connecting?.id === id
        ? null
        : {
            id,
            complete: () => {
              if (revision === request) void pick(id);
            },
          };
    render({ adding, connecting });
  }

  async function add(kind: string, needsConnection: boolean) {
    if (!current() || adding) return;
    revision++;
    adding = true;
    connecting = null;
    render({ adding, connecting });
    try {
      const { id, state } = await agentApi.add(kind);
      if (!current()) return;
      commit(state);
      adding = false;
      if (needsConnection) toggle(id);
      else {
        render({ adding, connecting });
        await pick(id);
      }
    } catch (error) {
      adding = false;
      if (!current()) return;
      render({ adding, connecting });
      toast.error("Could not add it", { description: String(error) });
    }
  }

  function suggest(state: ProvidersState) {
    if (revision || state.providers.some((p) => p.checkedAt === null)) return;
    if (isProviderUsable(state.providers.find((p) => p.id === state.selected))) return;
    const ready = state.providers.find(isProviderUsable);
    if (ready) return pick(ready.id);
  }
  return { mount, pick, add, toggle, suggest };
}
