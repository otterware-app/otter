import { listen } from "@otter/client/bridge";
import { useHandlers, useLatest } from "@otter/client/use-latest";
import { CHATS_SPACE } from "@otter/client/places";
import { useEffect, useLayoutEffect, useRef } from "react";
import { SCHEDULED_TASKS } from "@otter/extension-agents/ui/scheduled/navigation";
import { settleChat } from "@otter/extension-agents/client/chat-actions";
import {
  isBlank,
  newChat,
  showAgentInAppNotice,
  showChat,
  useChatEvents,
  useChats,
} from "@otter/extension-agents/client/chat-store";
import { useChatProvider } from "@otter/extension-agents/client/agent-providers";
import { useCommandHandlers, useCommandScope } from "../keybindings/dispatch";
import { features } from "../features";
import { NEW_CHAT } from "../shell/spaces";
import type { RightPanel } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

/** Settled or snoozed: the agent panel opens on a new chat instead. */
function activeChatShelved(): boolean {
  const { activeId, conversations } = useChats.getState();
  const active = conversations.find((c) => c.id === activeId);
  return !!active && (active.settledAt != null || (active.snoozedUntil ?? 0) > Date.now());
}

export function useHomeAgent(routes: HomeRoutes, leaveWorkspace: () => void, panel: RightPanel) {
  const {
    space,
    mailLoc,
    go,
    settings: { settingsRoute, dismissSettings },
  } = routes;
  const isChats = space?.kind === "chats";
  const selectedLabelId = mailLoc?.label ?? null;
  useChatEvents();
  const agentPanelOpen = panel.selected === "agent";
  const agentPanelShown = panel.visible === "agent";
  const closeChat = () => {
    if (agentPanelOpen) panel.select(null);
  };
  const openChat = () => {
    dismissSettings();
    if (isChats) leaveWorkspace();
    if (activeChatShelved()) newChat(selectedKind);
    panel.select("agent");
  };
  const toggleChat = () => {
    if (isChats && !settingsRoute) return false;
    if (agentPanelOpen && !settingsRoute) closeChat();
    else openChat();
  };
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const selectedKind = useChatProvider(undefined).selectedId ?? "";
  const activeChatId = useChats((s) => s.activeId);
  const { openWorkspace } = useHandlers({
    openWorkspace(chatId: string) {
      closeChat();
      showChat(chatId);
      go({ mailbox: CHATS_SPACE, label: chatId, messageId: null, account: null, focusId: null });
    },
  });
  useEffect(() => {
    const offOpen = listen("agent:openChat", (target) => {
      const owner = useChats.getState().owner;
      if (typeof target === "string") {
        if (owner?.legacy) openWorkspace(target);
      } else if (owner && target.owner === owner.id) openWorkspace(target.id);
    });
    const offNotice = listen("agent:inAppNotice", (notice) => {
      if (notice?.id && notice.title) showAgentInAppNotice(notice, openWorkspace);
    });
    return () => {
      offOpen();
      offNotice();
    };
  }, [openWorkspace]);
  // The agent panel's chat: its pages show in the browser beside the mail, as its group.
  const agentChatTitle = useChats(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.title ?? "",
  );
  const agentChat =
    agentPanelShown && activeChatId && features.browser
      ? {
          chatId: activeChatId,
          title: agentChatTitle || "Agent",
          onOpen: () => openWorkspace(activeChatId),
        }
      : null;
  const chatsLabel = isChats ? selectedLabelId : null;
  const focusFrame = useRef<number | null>(null);
  const showing = useLatest(
    settingsRoute ? null : isChats ? chatsLabel : agentPanelShown ? activeChatId : null,
  );
  useLayoutEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );
  const startNewChat = (replace = false) => {
    const owner = useChats.getState().owner;
    const id = newChat(selectedKind);
    if (isChats && !settingsRoute) go({ label: id }, replace);
    else openChat();
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      const current = useChats.getState();
      if (showing.current === id && current.owner === owner && current.activeId === id)
        chatInputRef.current?.focus();
    });
  };
  const showNewChat = useLatest(() => startNewChat(true));
  useEffect(() => {
    if (chatsLabel === NEW_CHAT) showNewChat.current();
    else if (chatsLabel && chatsLabel !== SCHEDULED_TASKS) showChat(chatsLabel);
  }, [chatsLabel, showNewChat]);
  useCommandScope(!settingsRoute && (isChats || agentPanelOpen) ? "chat" : null);

  useCommandHandlers({
    "agent.toggle": () => toggleChat(),
    "agent.openWorkspace": () => {
      dismissSettings();
      if (isChats) leaveWorkspace();
      else openWorkspace(activeChatId);
    },
    "agent.newChat": () => startNewChat(),
    "chat.new": () => startNewChat(),
    "agent.settle": () => {
      const chat = useChats.getState().conversations.find((c) => c.id === activeChatId);
      if (!chat || isBlank(chat)) return false;
      void settleChat(chat.id);
      if (isChats) go({ label: newChat(selectedKind) });
      else closeChat();
    },
  });
  return {
    activeChatId,
    agentChat,
    chatInputRef,
    agentPanelOpen,
    agentPanelShown,
    ...useHandlers({ openChat, closeChat, toggleChat, startNewChat: () => startNewChat() }),
    openWorkspace,
  };
}

export type HomeAgent = ReturnType<typeof useHomeAgent>;
