import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { router } from "expo-router";
import { Pressable, View } from "react-native";

import type { ChatListFilters } from "./use-chat-list.ts";

function Empty({
  title,
  line,
  top = 120,
  children,
}: {
  title: string;
  line?: string;
  top?: number;
  children?: React.ReactNode;
}) {
  return (
    <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 32, paddingTop: top }}>
      <Text size="xl" weight="semibold" accessibilityRole="header" style={{ textAlign: "center" }}>
        {title}
      </Text>
      {line ? (
        <Text size="base" color="mutedForeground" style={{ textAlign: "center" }}>
          {line}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

export function ChatListEmpty({
  query,
  ready,
  filters,
}: {
  query: string;
  ready: boolean;
  filters: ChatListFilters;
}) {
  const theme = useTheme();
  const { shelf, filter, setFilter, added, usable } = filters;
  if (!ready)
    return (
      <View style={{ paddingTop: 120 }}>
        <Spinner />
      </View>
    );
  if (query)
    return <Empty title="No results" line={"No chats matching “" + query + "”"} top={80} />;
  if (shelf === "snoozed")
    return <Empty title="Nothing snoozed" line="Snooze a chat to put it away until later." />;
  if (shelf === "settled")
    return (
      <Empty title="Nothing settled" line="Settled chats come back when there's news in them." />
    );
  if (filter)
    return (
      <Empty title="No active chats">
        <Pressable onPress={() => setFilter(null)} accessibilityRole="button" hitSlop={8}>
          <Text size="base" color="mutedForeground">
            Show all agents
          </Text>
        </Pressable>
      </Empty>
    );
  if (!usable)
    return (
      <Empty
        title={added ? "Connect an agent" : "Add an agent"}
        line="Chats run on your agents: Hermes, OpenClaw or varys, as many as you like. Add them in Settings › Agents."
      >
        <Pressable
          onPress={() => router.push("/settings")}
          accessibilityRole="button"
          style={{
            marginTop: 8,
            height: 42,
            paddingHorizontal: 20,
            borderRadius: 21,
            justifyContent: "center",
            backgroundColor: theme.colors.primary,
          }}
        >
          <Text size="md" weight="semibold" color="primaryForeground">
            Open Settings
          </Text>
        </Pressable>
      </Empty>
    );
  return <Empty title="No chats yet" line="Chats you start show up here." />;
}
