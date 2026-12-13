import { agentApi, type AgentSettingsPatch } from "@otter/client/agents/api";
import { useChats, type ChatsState } from "@otter/client/agents/chat-store";

type Owner = NonNullable<ChatsState["owner"]>;

// Accepted changes survive dismissing the sheet, in tap order, only for this sign-in.
const writes = new WeakMap<Owner, Promise<unknown>>();

export async function saveModelSettings(owner: Owner, patch: AgentSettingsPatch) {
  const write = async () => {
    if (useChats.getState().owner !== owner) return;
    return agentApi.updateSettings(patch);
  };
  const last = writes.get(owner);
  const next = last ? last.then(write, write) : write();
  writes.set(owner, next);
  try {
    const state = await next;
    if (useChats.getState().owner === owner) return state;
  } finally {
    if (writes.get(owner) === next) writes.delete(owner);
  }
}
