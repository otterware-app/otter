import { chatBackground, presentBackgroundWork } from "../../client/background-work.ts";
import { formatDuration } from "../../client/chat-runs.ts";
import { useNow } from "../../client/chat-shelves.ts";
import { useChats } from "../../client/chat-store.ts";
import { Sheet } from "@otter/ui-native/components/sheet";
import { Text } from "@otter/ui-native/components/text";
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";

/** What the chat's agent left running, each command with how long it's gone (T3 Code's sheet). */
export function BackgroundSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const work = useChats((s) => {
    const chat = s.conversations.find((c) => c.id === id);
    return chat ? chatBackground(s, chat) : null;
  });
  const now = useNow(1_000);
  return (
    <Sheet title="Background work" cancelLabel="Close" onCancel={() => router.back()}>
      {work ? (
        presentBackgroundWork(work).items.map((item) => (
          <View key={item.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text size="sm" weight="medium" numberOfLines={2} style={{ flex: 1 }}>
              {item.label}
            </Text>
            <Text size="xs" color="mutedForeground" tabular>
              {item.startedAt !== undefined
                ? formatDuration(now - item.startedAt)
                : work.waiting
                  ? "Waiting"
                  : "Running"}
            </Text>
          </View>
        ))
      ) : (
        <Text size="sm" color="mutedForeground" style={{ textAlign: "center" }}>
          Nothing running in the background.
        </Text>
      )}
    </Sheet>
  );
}
