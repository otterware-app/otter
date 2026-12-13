import { closeChatPages, useBrowser } from "@otter/extension-browser/ui/store";
import type { ChatsState } from "@otter/extension-agents/client/chat-store";

type ChatPages = Pick<ChatsState, "owner"> & { conversations: { id: string }[] };

export function closeRemovedChatPages(state: ChatPages, previous: ChatPages) {
  // On first hydration, restored tabs can precede their chats. After expiry or a switch,
  // even a page whose chat ID exists in both profiles belongs to the previous owner.
  if (previous.owner && previous.owner !== state.owner) {
    const chats = new Set(useBrowser.getState().tabs.map((tab) => tab.chatId));
    for (const id of chats) if (id) closeChatPages(id);
    return;
  }
  if (state.conversations === previous.conversations) return;
  const kept = new Set(state.conversations.map((chat) => chat.id));
  for (const chat of previous.conversations) if (!kept.has(chat.id)) closeChatPages(chat.id);
}
