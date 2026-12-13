import { discardDraft, showFoundMessage, useChats } from "../../client/chat-store.ts";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";

import { useRefreshAgents } from "@otter/otter-agents-mobile/extension-kit/agents/use-refresh-agents";
import { useHideBars } from "@otter/otter-agents-mobile/extension-kit/frame/frame-store";
import { openChat } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import { useBottomBarInset } from "@otter/otter-agents-mobile/extension-kit/frame/tab-root";
import { ChatListActions, useChatSettlement } from "./chat-list-actions.tsx";
import { ChatListEmpty } from "./chat-list-empty.tsx";
import { ChatListHeader } from "./chat-list-header.tsx";
import { listItemKey, visibleSelection, type ChatListMode } from "./chat-list-items.ts";
import { DraftRow, ListedChat, SearchedChat } from "./chat-list-rows.tsx";
import { ChatListToolbar } from "./chat-list-toolbar.tsx";
import { useChatList } from "./use-chat-list.ts";

export function ChatsScreen() {
  const ownerId = useChats((s) => s.owner?.id);
  return <Chats key={ownerId} />;
}

function Chats() {
  const theme = useTheme();
  const barInset = useBottomBarInset();
  const [mode, setMode] = useState<ChatListMode>({ kind: "browse" });
  const selecting = mode.kind === "select";
  const query = mode.kind === "search" ? mode.query.trim() : "";
  useHideBars(selecting);
  const { ready, items, filters, now, drafts, unseen, showsAgent, shelf, showMore } = useChatList({
    query,
    selecting,
  });
  const refresh = useRefreshAgents();
  const settlement = useChatSettlement();
  const selection = selecting ? visibleSelection(items, mode.ids) : null;
  const toggle = (id: string) => {
    haptics.tap();
    setMode((current) => {
      if (current.kind !== "select") return current;
      const ids = new Set(current.ids);
      if (!ids.delete(id)) ids.add(id);
      return { kind: "select", ids };
    });
  };
  const search = (text: string) =>
    setMode((current) => (current.kind === "search" ? { kind: "search", query: text } : current));

  return (
    <>
      <ChatListToolbar
        filters={filters}
        mode={mode}
        selectedCount={selection?.length ?? 0}
        setMode={setMode}
      />
      <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
        <FlashList
          data={ready ? items : []}
          keyExtractor={listItemKey}
          getItemType={(item) => item.kind}
          maintainVisibleContentPosition={{ disabled: true }}
          extraData={{ mode, now, showsAgent, shelf, drafts, unseen }}
          contentInsetAdjustmentBehavior="automatic"
          contentInset={{ bottom: barInset }}
          scrollIndicatorInsets={{ bottom: barInset }}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl {...refresh} />}
          ListHeaderComponent={<ChatListHeader filters={filters} mode={mode} onChange={search} />}
          ListEmptyComponent={<ChatListEmpty ready={ready} query={query} filters={filters} />}
          renderItem={({ item }) => {
            switch (item.kind) {
              case "section":
                return (
                  <Text
                    size="md"
                    weight="semibold"
                    accessibilityRole="header"
                    style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 }}
                  >
                    {item.title}
                  </Text>
                );
              case "more":
                return (
                  <Pressable
                    onPress={showMore}
                    accessibilityRole="button"
                    style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}
                  >
                    <Text size="md" weight="medium" color="primary">
                      Show {item.count} more
                    </Text>
                  </Pressable>
                );
              case "draft":
                return (
                  <DraftRow
                    chat={item.chat}
                    draft={drafts[item.chat.id] ?? ""}
                    discard={() => discardDraft(item.chat.id)}
                  />
                );
              case "found":
                return (
                  <SearchedChat
                    chat={item.chat}
                    now={now}
                    showAgent={showsAgent}
                    titleRanges={item.ranges}
                    excerpt={item.excerpt}
                    open={() => {
                      showFoundMessage(
                        item.excerpt ? { turnId: item.excerpt.turnId, query } : null,
                      );
                      openChat(item.chat.id);
                    }}
                  />
                );
              case "chat":
                return (
                  <ListedChat
                    chat={item.chat}
                    now={now}
                    showAgent={showsAgent}
                    shelf={shelf}
                    selecting={selecting}
                    picked={selecting && mode.ids.has(item.chat.id)}
                    toggle={() => toggle(item.chat.id)}
                    unread={unseen.has(item.chat.id)}
                    settle={() => settlement.settle([item.chat])}
                    settled={settlement.settled}
                  />
                );
            }
          }}
        />
      </View>
      <ChatListActions
        selection={selection}
        settlement={settlement}
        endSelecting={() => setMode({ kind: "browse" })}
      />
    </>
  );
}
