import { useEffect } from "react";
import { useAutoSettleDays } from "@otter/extension-agents/client/auto-settle";
import { chatShelf, useNow } from "@otter/extension-agents/client/chat-shelves";
import { useChats, type ChatsState } from "@otter/extension-agents/client/chat-state";
import { isPageVisible, onPageHidden } from "@otter/extension-browser/ui/page-host";
import { closeChatPages, useBrowser } from "@otter/extension-browser/ui/store";

type ChatPages = Pick<ChatsState, "owner" | "ready" | "conversations" | "runs" | "watched">;

export function cleanChatPages(
  state: ChatPages,
  previous: ChatPages,
  now: number,
  autoSettleDays: number | null,
  visible = isPageVisible,
) {
  if (previous.owner && previous.owner !== state.owner) {
    closeChatPages(() => true);
    return;
  }
  // Restored tabs can arrive before the first list of chats.
  if (!state.ready || !useBrowser.getState().tabs.some((tab) => tab.chatId)) return;
  const chats = new Map(state.conversations.map((chat) => [chat.id, chat]));
  closeChatPages((id, tabId) => {
    const chat = chats.get(id);
    if (!chat) return true;
    // A settled chat can still be open for review. Its panel restores pages while mounted.
    if (visible(tabId) || state.watched === id || state.runs[id] || chat.openRequest) return false;
    return chatShelf(chat, { working: false, needsYou: false, now, autoSettleDays }) === "settled";
  });
}

export function ChatPageCleanup() {
  const days = useAutoSettleDays();
  const now = useNow(30_000);
  useEffect(() => {
    const current = useChats.getState();
    cleanChatPages(current, current, now, days);
    const stopWatching = useChats.subscribe((state, previous) => {
      if (
        state.owner !== previous.owner ||
        state.ready !== previous.ready ||
        state.conversations !== previous.conversations ||
        state.runs !== previous.runs ||
        state.watched !== previous.watched
      )
        cleanChatPages(state, previous, Date.now(), days);
    });
    const stopHidden = onPageHidden(() => {
      const latest = useChats.getState();
      cleanChatPages(latest, latest, Date.now(), days);
    });
    return () => {
      stopWatching();
      stopHidden();
    };
  }, [days, now]);
  return null;
}
