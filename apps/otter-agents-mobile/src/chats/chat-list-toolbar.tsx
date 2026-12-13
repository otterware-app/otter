import { markChatsSeen, useChats } from "@otter/client/agents/chat-store";
import { Text } from "@otter/ui-native/components/text";
import { Stack, router } from "expo-router";
import { View } from "react-native";

import type { ChatListMode } from "./chat-list-items.ts";
import type { ChatListFilters } from "./use-chat-list.ts";

export function ChatListToolbar({
  filters,
  mode,
  selectedCount,
  setMode,
}: {
  filters: ChatListFilters;
  mode: ChatListMode;
  selectedCount: number;
  setMode: (mode: ChatListMode) => void;
}) {
  const { agents, filter, setFilter, usable } = filters;
  const unseen = useChats((s) => s.unseen);
  const selecting = mode.kind === "select";
  const searching = mode.kind === "search";
  const onDone = () => setMode({ kind: "browse" });
  const onSearch = () => setMode({ kind: "search", query: "" });
  const onSelect = () => setMode({ kind: "select", ids: new Set() });
  return (
    <>
      <Stack.Screen
        options={{
          title: selecting
            ? selectedCount === 0
              ? "Select chats"
              : `${selectedCount} selected`
            : "",
        }}
      />
      {selecting ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="checkmark" onPress={onDone}>
            Done
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : (
        <>
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.View hidesSharedBackground>
              <View
                style={{ flexDirection: "row", gap: 5 }}
                accessible
                accessibilityRole="header"
                accessibilityLabel="Otter Agents"
              >
                <Text size="xl" weight="medium" style={{ letterSpacing: -0.5 }}>
                  Otter
                </Text>
                <Text
                  size="xl"
                  weight="medium"
                  color="mutedForeground"
                  style={{ letterSpacing: -0.5 }}
                >
                  Agents
                </Text>
              </View>
            </Stack.Toolbar.View>
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            {searching ? (
              <Stack.Toolbar.Button
                icon="xmark"
                accessibilityLabel="Close search"
                onPress={onDone}
              />
            ) : (
              <Stack.Toolbar.Button
                icon="magnifyingglass"
                accessibilityLabel="Search chats"
                onPress={onSearch}
              />
            )}
            <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More">
              <Stack.Toolbar.MenuAction icon="checkmark.circle" onPress={onSelect}>
                Select chats
              </Stack.Toolbar.MenuAction>
              {unseen.size > 0 ? (
                <Stack.Toolbar.MenuAction
                  icon="checkmark.message"
                  onPress={() => markChatsSeen(unseen)}
                >
                  Read all
                </Stack.Toolbar.MenuAction>
              ) : null}
              {agents.length > 1 || filter ? (
                <Stack.Toolbar.Menu icon="person.2" title="Agent">
                  <Stack.Toolbar.MenuAction isOn={!filter} onPress={() => setFilter(null)}>
                    All agents
                  </Stack.Toolbar.MenuAction>
                  {agents.map((agent) => (
                    <Stack.Toolbar.MenuAction
                      key={agent.key}
                      isOn={filter === agent.key}
                      onPress={() => setFilter(agent.key)}
                    >
                      {`${agent.name} (${agent.count})`}
                    </Stack.Toolbar.MenuAction>
                  ))}
                </Stack.Toolbar.Menu>
              ) : null}
              {usable ? (
                <Stack.Toolbar.MenuAction icon="tray.full" onPress={() => router.push("/sessions")}>
                  On your agents
                </Stack.Toolbar.MenuAction>
              ) : null}
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Button
              icon="gearshape"
              accessibilityLabel="Settings"
              onPress={() => router.push("/settings")}
            />
          </Stack.Toolbar>
        </>
      )}
    </>
  );
}
