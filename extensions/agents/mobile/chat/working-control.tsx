import { chatBackground, presentBackgroundWork } from "../../client/background-work.ts";
import { runClock } from "../../client/chat-list.ts";
import { useChats } from "../../client/chat-store.ts";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { router } from "expo-router";
import { memo, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import Animated, { LinearTransition, SlideInDown, SlideOutDown } from "react-native-reanimated";

import { usePromotedBrowser } from "./browser-source.ts";

/** The time, a second at a time while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** The run's clock, the agent's browser and what's queued, floating over the composer. */
export const WorkingControl = memo(function WorkingControl({ chatId }: { chatId: string }) {
  const theme = useTheme();
  const running = useChats((s) => Boolean(s.runs[chatId]));
  const now = useNow(running);
  const clock = useChats((s) => {
    const chat = s.conversations.find((c) => c.id === chatId);
    return chat ? runClock(s, chat, now) : null;
  });
  const work = useChats((s) => {
    const chat = s.conversations.find((c) => c.id === chatId);
    return chat ? chatBackground(s, chat) : null;
  });
  const background = work && presentBackgroundWork(work);
  const status = Boolean(clock || background);
  const queued = useChats((s) => s.queue.filter((m) => m.convoId === chatId).length);
  const browser = usePromotedBrowser(chatId);
  if (!status && !browser && queued === 0) return null;
  return (
    <Animated.View
      entering={SlideInDown.duration(200)}
      exiting={SlideOutDown.duration(180)}
      layout={LinearTransition.duration(200)}
      pointerEvents="box-none"
      style={{ alignItems: "center", marginBottom: 4, marginHorizontal: 16 }}
    >
      <Glass
        interactive
        style={{ height: 38, maxWidth: "100%", flexDirection: "row", alignItems: "center" }}
      >
        {clock ? (
          <Text size="body" weight="medium" tabular style={{ paddingHorizontal: 14 }}>
            {clock}
          </Text>
        ) : null}
        {background ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[background.title, background.description]
              .filter(Boolean)
              .join(": ")}
            accessibilityHint="Shows what's still running"
            onPress={() =>
              router.push({ pathname: "/agents/[id]/background", params: { id: chatId } })
            }
            style={{
              height: 38,
              flexShrink: 1,
              paddingHorizontal: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Icon name="terminal" size={13} color="mutedForeground" />
            <Text size="body" weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
              {background.title}
            </Text>
          </Pressable>
        ) : null}
        {status && (browser || queued > 0) ? (
          <View style={{ width: 1, height: 16, backgroundColor: theme.colors.border }} />
        ) : null}
        {browser ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="View browser"
            accessibilityHint="Watch and control the browser tab open in this chat"
            onPress={() =>
              router.push({ pathname: "/agents/[id]/browser", params: { id: chatId } })
            }
            style={{
              height: 38,
              minWidth: 44,
              paddingHorizontal: !status && queued === 0 ? 16 : 0,
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Icon name="globe" size={20} />
            {!status && queued === 0 ? (
              <Text size="body" weight="medium">
                View browser
              </Text>
            ) : null}
          </Pressable>
        ) : null}
        {(status || browser) && queued > 0 ? (
          <View style={{ width: 1, height: 16, backgroundColor: theme.colors.border }} />
        ) : null}
        {queued > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${queued} queued`}
            onPress={() => router.push({ pathname: "/agents/[id]/queue", params: { id: chatId } })}
            style={{
              height: 38,
              paddingHorizontal: 14,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Icon name="list.number" size={13} />
            <Text size="body" weight="medium">
              {queued} queued
            </Text>
          </Pressable>
        ) : null}
      </Glass>
    </Animated.View>
  );
});
