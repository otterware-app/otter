import { openClawAgentId, useChatProvider } from "../../client/agent-providers.ts";
import { agentNameOf } from "../../client/chat-list.ts";
import { useChats } from "../../client/chat-store.ts";
import { pickedAgent } from "../../client/model-picker.ts";

import { agentTraits } from "@otter/otter-agents-mobile/extension-kit/agents/registry";

/**
 * Who a chat's footer talks to: its own agent once it has started, else the one new chats start
 * with, and for a gateway the gateway's agent (by name, as the cards say it).
 */
export function useChatAgent(chatId: string) {
  const convo = useChats((s) => s.conversations.find((c) => c.id === chatId));
  const chat = useChatProvider(convo);
  const traits = agentTraits(chat.provider?.kind);
  const blank = !convo || (convo.turns.length === 0 && !convo.sessionId && convo.loaded !== false);
  const gatewayAgent = pickedAgent(
    chat.provider,
    blank ? null : openClawAgentId(convo.sessionId),
    Boolean(traits?.subAgents),
  ).slug;
  return {
    ...chat,
    convo,
    traits,
    blank,
    gatewayAgent,
    label: agentNameOf(chat.state, chat.id ?? "", gatewayAgent),
  };
}

export type ChatAgent = ReturnType<typeof useChatAgent>;
