import { listen } from "@otter/client/bridge";
import { useHandlers, useLatest } from "@otter/client/use-latest";
import { CHATS_SPACE } from "@otter/client/places";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useCommandHandlers, useKeybindingContext } from "../keybindings/dispatch";
import { features } from "../features";
import { NEW_CHAT } from "../shell/spaces";
import type { HomeRoutes } from "./use-routes";

/** Settled or snoozed: the small window opens on a new chat instead. */
function activeChatShelved(): boolean {
  const { activeId, conversations } = useChats.getState();
  const active = conversations.find((c) => c.id === activeId);
  return !!active && (active.settledAt != null || (active.snoozedUntil ?? 0) > Date.now());
}

export function useHomeAgent(routes: HomeRoutes, leaveWorkspace: () => void) {
  const {
    space,
    mailLoc,
    go,
    settings: { settingsRoute, dismissSettings },
  } = routes;
  const isChats = space?.kind === "chats";
  const selectedLabelId = mailLoc?.label ?? null;
  useChatEvents();
  const [chatWindowOpen, setChatWindowOpen] = useState(
    () => localStorage.getItem("gmail:chat-window-open") === "1",
  );
  const setChatWindow = (open: boolean) => {
    localStorage.setItem("gmail:chat-window-open", open ? "1" : "0");
    setChatWindowOpen(open);
  };
  const openChat = () => {
    dismissSettings();
    if (isChats) leaveWorkspace();
    if (activeChatShelved()) newChat(selectedKind);
    setChatWindow(true);
  };
  const chatWindowShown = chatWindowOpen && !isChats && !settingsRoute;
  const closeChat = () => setChatWindow(false);
  const toggleChat = () => {
    if (isChats && !settingsRoute) return false;
    if (chatWindowOpen && !settingsRoute) setChatWindow(false);
    else openChat();
  };
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const selectedKind = useChatProvider(undefined).selectedId ?? "";
  const activeChatId = useChats((s) => s.activeId);
  const { openWorkspace } = useHandlers({
    openWorkspace(chatId: string) {
      setChatWindow(false);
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
  // The small agent window's chat: its pages show in the browser beside the mail, as its group.
  const agentChatTitle = useChats(
    (s) => s.conversations.find((c) => c.id === s.activeId)?.title ?? "",
  );
  const agentChat =
    chatWindowShown && activeChatId && features.browser
      ? {
          chatId: activeChatId,
          title: agentChatTitle || "Agent",
          onOpen: () => openWorkspace(activeChatId),
        }
      : null;
  const showNewChat = useLatest(() => go({ label: newChat(selectedKind) }, true));
  const chatsLabel = isChats ? selectedLabelId : null;
  useEffect(() => {
    if (chatsLabel === NEW_CHAT) showNewChat.current();
    else if (chatsLabel && chatsLabel !== SCHEDULED_TASKS) showChat(chatsLabel);
  }, [chatsLabel, showNewChat]);
  const focusFrame = useRef<number | null>(null);
  const showing = useLatest(chatWindowShown);
  useLayoutEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );
  const startNewChat = () => {
    if (isChats && !settingsRoute) {
      go({ label: newChat(selectedKind) });
      return;
    }
    const owner = useChats.getState().owner;
    const id = newChat(selectedKind);
    openChat();
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      const current = useChats.getState();
      if (showing.current && current.owner === owner && current.activeId === id)
        chatInputRef.current?.focus();
    });
  };
  useKeybindingContext("agentOpen", !settingsRoute && (isChats || chatWindowOpen));

  useCommandHandlers({
    "agent.toggle": () => toggleChat(),
    "agent.openWorkspace": () => {
      dismissSettings();
      if (isChats) leaveWorkspace();
      else openWorkspace(activeChatId);
    },
    "agent.newChat": () => startNewChat(),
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
    chatWindowOpen,
    chatWindowShown,
    ...useHandlers({ openChat, closeChat, toggleChat, startNewChat }),
    openWorkspace,
  };
}

export type HomeAgent = ReturnType<typeof useHomeAgent>;
