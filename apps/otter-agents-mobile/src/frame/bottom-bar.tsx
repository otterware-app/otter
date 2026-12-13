import { useAgentProviders } from "@otter/extension-agents/client/agent-providers";
import {
  scheduledSummary,
  useScheduledTasks,
} from "@otter/extension-agents/client/agent-scheduled";
import { unreadChats } from "@otter/extension-agents/client/chat-list";
import { useChats } from "@otter/extension-agents/client/chat-store";
import { useReduceMotion } from "@otter/ui-native/accessibility";
import {
  DockPill,
  FLOATING_BAR_HEIGHT,
  FLOATING_TABS_HEIGHT,
  FloatingBar,
  type LiquidTabItem,
} from "@otter/ui-native/components/floating-bar";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme } from "@otter/ui-native/theme";
import { router } from "expo-router";
import { useRef, type ComponentRef } from "react";
import { Pressable, View } from "react-native";

import { measurePill, startAskMorph, useAskMorph } from "./ask-morph.tsx";
import { showCard } from "./frame-store.ts";
import { openChat, useAsk } from "./navigation.ts";
import { TABS, type Tab } from "./tabs.ts";

export const TABS_HEIGHT = FLOATING_TABS_HEIGHT;
export const BAR_HEIGHT = FLOATING_BAR_HEIGHT;

/** How many chats are unread or wait on you, and whether a scheduled task fails. */
function useBadges() {
  const unread = useChats((s) => unreadChats(s).size);
  const failing = scheduledSummary(useScheduledTasks().data ?? []).failing;
  return { unread: unread > 0 ? String(unread) : undefined, failing };
}

/**
 * Floating Liquid Glass ask bar above the frameless native Liquid Glass tab bar.
 */
export function BottomBar({ tab, hidden }: { tab: Tab; hidden: boolean }) {
  const { unread, failing } = useBadges();
  const items: LiquidTabItem[] = TABS.map((t) => ({
    id: t.id,
    label: t.name,
    icon: t.icon,
    activeIcon: t.activeIcon,
    badge: t.id === "chats" ? unread : undefined,
    dot: t.id === "scheduled" && failing ? "error" : undefined,
    onPress: () => router.navigate(t.href),
    onLongPress: () => showCard({ kind: "recents", tab: t.id }),
  }));

  return <FloatingBar pill={<AskBar />} tabs={items} selectedId={tab} hidden={hidden} />;
}

/**
 * The floating composer pill over the tabs: the words to ask the agent a new chat goes to (touch
 * and hold to choose another), and New chat (touch and hold for drafts).
 */
function AskBar() {
  const theme = useTheme();
  const state = useAgentProviders().data;
  const agent = state?.providers.find((p) => p.id === state.selected);
  const words = agent ? `Ask ${agent.name}` : "New chat";
  const pill = useRef<ComponentRef<typeof View>>(null);
  const measuring = useRef(false);
  const reduceMotion = useReduceMotion();
  const morphing = useAskMorph((s) => s.morph !== null);
  const ask = useAsk((id) => {
    if (measuring.current || useAskMorph.getState().morph) return;
    if (reduceMotion || !pill.current) {
      openChat(id);
      return;
    }
    measuring.current = true;
    measurePill(pill.current, (bounds) => {
      measuring.current = false;
      if (!bounds) {
        openChat(id);
        return;
      }
      startAskMorph(id, bounds, words);
      // Give the overlay a frame to take over the pill before UIKit captures the outgoing screen.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => openChat(id, { morph: true }));
      });
    });
  });
  return (
    <View
      ref={pill}
      collapsable={false}
      accessibilityElementsHidden={morphing}
      pointerEvents={morphing ? "none" : "auto"}
      style={morphing ? { opacity: 0 } : undefined}
    >
      <DockPill>
        <Pressable
          onPress={ask}
          onLongPress={() => {
            haptics.impact();
            showCard({ kind: "agents" });
          }}
          delayLongPress={400}
          accessibilityRole="button"
          accessibilityLabel={words}
          accessibilityActions={[{ name: "activate" }, { name: "agent", label: "Choose agent" }]}
          onAccessibilityAction={(event) =>
            event.nativeEvent.actionName === "agent" ? showCard({ kind: "agents" }) : ask()
          }
          testID="New chat"
          style={{ flex: 1, minHeight: 38, justifyContent: "center", paddingLeft: 14 }}
        >
          <Text size="base" color="mutedForeground" numberOfLines={1}>
            {words}
          </Text>
        </Pressable>
        <Pressable
          onPress={ask}
          onLongPress={() => {
            haptics.impact();
            showCard({ kind: "drafts" });
          }}
          delayLongPress={400}
          accessibilityRole="button"
          accessibilityLabel="Write a new chat"
          accessibilityActions={[{ name: "activate" }, { name: "drafts", label: "Drafts" }]}
          onAccessibilityAction={(event) =>
            event.nativeEvent.actionName === "drafts" ? showCard({ kind: "drafts" }) : ask()
          }
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            backgroundColor: theme.colors.foreground,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="square.and.pencil" size={16} weight="semibold" color="canvas" />
        </Pressable>
      </DockPill>
    </View>
  );
}
