import { bringBackChat, settleChat } from "../../client/chat-actions.ts";
import {
  deleteConversation,
  markChatsSeen,
  useChats,
  type Conversation,
} from "../../client/chat-store.ts";
import { Toast } from "@otter/ui-native/components/toast";
import { haptics } from "@otter/ui-native/haptics";
import { useEffect, useState } from "react";
import { ActionSheetIOS } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useBottomBarInset } from "@otter/otter-agents-mobile/extension-kit/frame/tab-root";
import { useScreenFocus } from "@otter/otter-agents-mobile/extension-kit/frame/use-screen-focus";
import { SelectionBar } from "./selection-bar.tsx";

export function useChatSettlement() {
  const [undo, setUndo] = useState<string[]>([]);

  useEffect(() => {
    if (undo.length === 0) return;
    const timer = setTimeout(() => setUndo([]), 5000);
    return () => clearTimeout(timer);
  }, [undo]);
  const settle = (chats: Conversation[]) => {
    haptics.impact();
    for (const chat of chats) void settleChat(chat.id);
    setUndo(chats.map((chat) => chat.id));
  };
  const settled = (chat: Conversation) => setUndo([chat.id]);
  const restore = () => {
    for (const id of undo) void bringBackChat(id);
    setUndo([]);
  };
  return { count: undo.length, settle, settled, restore };
}

export function ChatListActions({
  selection,
  settlement,
  endSelecting,
}: {
  selection: Conversation[] | null;
  settlement: ReturnType<typeof useChatSettlement>;
  endSelecting: () => void;
}) {
  const focus = useScreenFocus();
  const unseen = useChats((s) => s.unseen);
  const insets = useSafeAreaInsets();
  const barInset = useBottomBarInset();
  const { count, settle, restore } = settlement;
  const deleteSelected = () => {
    const session = focus.current;
    if (!selection?.length || !session) return;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: `Delete ${selection.length} chat${selection.length === 1 ? "" : "s"}?`,
        message: "They're deleted on every device.",
        options: ["Delete", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
      },
      (index) => {
        if (index !== 0 || session.aborted) return;
        for (const chat of selection) deleteConversation(chat.id, chat.provider);
        endSelecting();
      },
    );
  };
  if (selection)
    return (
      <Animated.View
        entering={SlideInDown.duration(200)}
        exiting={SlideOutDown.duration(200)}
        style={{ position: "absolute", left: 20, right: 20, bottom: insets.bottom + 4 }}
      >
        <SelectionBar
          disabled={selection.length === 0}
          canRead={selection.some((chat) => unseen.has(chat.id))}
          settle={() => {
            settle(selection);
            endSelecting();
          }}
          read={() => {
            markChatsSeen(selection.map((chat) => chat.id));
            endSelecting();
          }}
          remove={deleteSelected}
        />
      </Animated.View>
    );
  if (!count) return null;
  return (
    <Animated.View
      entering={SlideInDown.duration(200)}
      exiting={SlideOutDown.duration(180)}
      style={{ position: "absolute", left: 0, right: 0, bottom: insets.bottom + barInset + 8 }}
    >
      <Toast
        text={count === 1 ? "Settled chat" : `Settled ${count} chats`}
        action={{ label: "Undo", run: restore }}
      />
    </Animated.View>
  );
}
