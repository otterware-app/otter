import { isProviderUsable, useAgentProviders } from "../../client/agent-providers.ts";
import { useAutoSettleDays } from "../../client/auto-settle.ts";
import {
  agentNameOf,
  chatAgentOf,
  chatAgents,
  chatsWaitingOnYou,
  getChatAgentFilter,
  getChatShelf,
  newDraftChats,
  setChatAgentFilter,
  setChatShelf,
  type ListedShelf,
  unreadChats,
  useChatMessageSearch,
  workingChats,
} from "../../client/chat-list.ts";
import { shelveChats, useNow } from "../../client/chat-shelves.ts";
import { isBlank, useChats } from "../../client/chat-store.ts";
import { startup } from "@otter/mobile/start";
import { useEffect, useState } from "react";

import { searchItems, shelfItems } from "./chat-list-items.ts";

const PAGE = 25;

export function useChatList({ query, selecting }: { query: string; selecting: boolean }) {
  const ready = useChats((s) => s.ready);
  const conversations = useChats((s) => s.conversations);
  const drafts = useChats((s) => s.drafts);
  const unseen = useChats((s) => s.unseen);
  const runs = useChats((s) => s.runs);
  const background = useChats((s) => s.background);
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const providers = useAgentProviders().data;
  const autoSettleDays = useAutoSettleDays();
  const now = useNow(30_000);

  const [shelf, setShelfState] = useState(getChatShelf);
  const [savedFilter, setFilterState] = useState(getChatAgentFilter);
  const [settledShown, setSettledShown] = useState(PAGE);

  const setShelf = (next: ListedShelf) => {
    setChatShelf(next);
    setShelfState(next);
  };

  const setFilter = (key: string | null) => {
    setChatAgentFilter(key);
    setFilterState(key);
    setSettledShown(PAGE);
  };

  const listedAll = conversations.filter((c) => !isBlank(c));
  const agents = [...chatAgents(conversations)]
    .map(([key, a]) => ({ key, ...a, name: agentNameOf(providers, a.id, a.agent) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const filtered = agents.find((a) => a.key === savedFilter);
  const filter = filtered?.key ?? null;
  const listed = listedAll.filter((c) => !filter || chatAgentOf(c).key === filter);
  const needsYou = chatsWaitingOnYou({ runs, approvals, questions });
  const shelves = shelveChats(listed, {
    working: workingChats({ runs, background, conversations }),
    needsYou,
    now,
    autoSettleDays,
  });
  const active = [...shelves.pinned, ...shelves.active];
  const shown = shelf === "active" ? active : shelves[shelf];
  const unread = unreadChats({ unseen, runs, approvals, questions });
  const newDrafts =
    shelf === "active" && !filter && !selecting
      ? newDraftChats(conversations, drafts, { openId: "", openedWithDraft: false, agent: null })
      : [];
  const showsAgent = agents.length > 1 && !filter;
  const usable = providers?.providers.some(isProviderUsable) ?? false;

  const needle = query.trim();
  const matches = useChatMessageSearch(needle).data;

  useEffect(() => {
    if (ready && listedAll.length > 0 && !startup.listShownAt) startup.listShownAt = Date.now();
  }, [ready, listedAll.length]);

  const items = needle
    ? searchItems(listedAll, needle, now, matches)
    : shelfItems(shown, newDrafts, shelf === "settled" ? settledShown : undefined);

  return {
    items,
    ready,
    now,
    drafts,
    unseen,
    showsAgent,
    shelf,
    showMore: () => setSettledShown((n) => n + PAGE),
    filters: {
      shelf,
      setShelf,
      agents,
      filtered,
      filter,
      setFilter,
      counts: {
        active: active.filter((c) => unread.has(c.id)).length,
        snoozed: shelves.snoozed.length,
        settled: shelves.settled.length,
      },
      usable,
      added: Boolean(providers?.providers.length),
    },
  };
}

export type ChatListFilters = ReturnType<typeof useChatList>["filters"];
