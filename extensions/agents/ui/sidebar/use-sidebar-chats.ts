import { useState } from "react";
import { useAutoSettleDays } from "../../client/auto-settle.ts";
import {
  agentNameOf,
  chatAgentOf,
  chatAgents,
  chatRowStatus,
  chatsWaitingOnYou,
  getChatAgentFilter,
  newDraftChats,
  setChatAgentFilter,
  workingChats,
} from "../../client/chat-list.ts";
import { hasDraft, isBlank, isElsewhere, useChats } from "../../client/chat-store.ts";
import { shelveChats, useNow } from "../../client/chat-shelves.ts";
import { openClawAgentId, useAgentProviders } from "../../client/agent-providers.ts";
import { previewDrop, type PendingDrop } from "./shelf-items";

export function useSidebarChats(chatId: string) {
  const conversations = useChats((s) => s.conversations);
  const unseen = useChats((s) => s.unseen);
  const runs = useChats((s) => s.runs);
  const background = useChats((s) => s.background);
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const drafts = useChats((s) => s.drafts);
  const device = useChats((s) => s.device);
  const now = useNow(Object.keys(runs).length > 0 ? 1_000 : 30_000);
  const autoSettleDays = useAutoSettleDays();
  const providersState = useAgentProviders().data;
  const providers = providersState?.providers ?? [];
  const [agentFilter, setAgentFilter] = useState(getChatAgentFilter);
  // A drop shows at once, while the chat loads and saves (T3 Code's optimistic drop).
  const [held, setHeld] = useState<PendingDrop | null>(null);
  const pickAgent = (key: string | null) => {
    setAgentFilter(key);
    setChatAgentFilter(key);
  };

  const agents = chatAgents(conversations);
  const agentName = (id: string, agent: string | null) => agentNameOf(providersState, id, agent);
  const filter = agentFilter && agents.has(agentFilter) ? agentFilter : null;
  const statusState = { runs, background, approvals, questions, conversations, unseen };
  const waiting = chatsWaitingOnYou(statusState);
  const listed = previewDrop(conversations, held);
  const shown = listed.filter((c) => !isBlank(c) && (!filter || chatAgentOf(c).key === filter));
  const shelves = shelveChats(shown, {
    working: workingChats(statusState),
    needsYou: waiting,
    now,
    autoSettleDays,
  });
  const current = conversations.find((c) => c.id === chatId);

  // A new chat you're writing joins the drafts once you leave it, not as you type (T3 Code's).
  const [opened, setOpened] = useState({ chatId: "", hadDraft: false });
  if (opened.chatId !== chatId) setOpened({ chatId, hadDraft: hasDraft(drafts, chatId) });
  const newDrafts = newDraftChats(conversations, drafts, {
    openId: chatId,
    openedWithDraft: opened.hadDraft,
    agent: filter,
  });
  const onNewChatPage = current !== undefined && isBlank(current) && !newDrafts.includes(current);

  const chatById = new Map(listed.map((c) => [c.id, c]));

  function row(id: string) {
    const chat = chatById.get(id)!;
    const selected = id === chatId;
    const agent = openClawAgentId(chat.sessionId);
    return {
      chat,
      selected,
      agent,
      name: agentName(chat.provider, agent),
      titles: Boolean(providers.find((p) => p.id === chat.provider)?.titles),
      status: chatRowStatus(statusState, chat, selected, now),
      unread: unseen.has(id) && !selected,
      drafted: !selected && hasDraft(drafts, id),
      elsewhere: isElsewhere(chat, device) ? chat.device?.name : undefined,
    };
  }

  return {
    now,
    shelves,
    row,
    shown,
    onNewChatPage,
    newDrafts,
    drafts,
    saving: held !== null,
    setHeld,
    agents,
    filter,
    pickAgent,
    agentName,
  };
}

export type ChatSummary = ReturnType<ReturnType<typeof useSidebarChats>["row"]>;
export type AgentName = ReturnType<typeof useSidebarChats>["agentName"];
