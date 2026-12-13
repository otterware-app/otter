import { isBlank, useChats } from "@otter/extension-agents/client/chat-store";
import { GlassPopover } from "@otter/ui-native/components/glass-popover";
import { Toast } from "@otter/ui-native/components/toast";
import { usePathname } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AskMorphOverlay } from "./ask-morph.tsx";
import { BottomBar, TABS_HEIGHT } from "./bottom-bar.tsx";
import { showCard, showFinished, useFrame } from "./frame-store.ts";
import { openChat } from "./navigation.ts";
import { cardAlignment, RecentsCard } from "./recents-card.tsx";
import type { Tab } from "./tabs.ts";

function tabRouteState(pathname: string): { tab: Tab | null; isRoot: boolean } {
  if (pathname === "/scheduled" || pathname.startsWith("/scheduled/")) {
    return { tab: "scheduled", isRoot: pathname === "/scheduled" };
  }
  if (pathname === "/drive" || pathname.startsWith("/drive/")) {
    return { tab: "drive", isRoot: pathname === "/drive" };
  }
  if (pathname === "/" || pathname === "") {
    return { tab: "chats", isRoot: true };
  }
  if (pathname.startsWith("/agents/") || pathname === "/new" || pathname === "/sessions") {
    return { tab: "chats", isRoot: false };
  }
  // Modal routes above tabs (e.g. /settings): keep the underlying tab steady.
  return { tab: null, isRoot: false };
}

/**
 * The app's frame: three tabs (Chats, Scheduled, Drive), each its own stack, with a single
 * persistent floating Liquid Glass bar (`BottomBar`) so the native `LiquidTabControlView` loupe
 * glides continuously across tab switches, plus the glass popover and finished-chat toast.
 */
export function TabsFrame() {
  const pathname = usePathname();
  const hiding = useFrame((s) => s.hiding > 0);
  const [lastTab, setLastTab] = useState<Tab>("chats");
  const { tab: routeTab, isRoot } = tabRouteState(pathname);
  if (routeTab && routeTab !== lastTab) setLastTab(routeTab);
  const tab = routeTab ?? lastTab;

  return (
    <View style={{ flex: 1 }}>
      <Tabs tabBar={() => null} screenOptions={{ headerShown: false, lazy: false }}>
        <Tabs.Screen name="(chats)" />
        <Tabs.Screen name="(scheduled)" />
        <Tabs.Screen name="(drive)" />
      </Tabs>
      <View pointerEvents="box-none" style={isRoot ? StyleSheet.absoluteFill : { display: "none" }}>
        <BottomBar tab={tab} hidden={hiding} />
      </View>
      <CardOverlay />
      <FinishedNotice />
      <AskMorphOverlay />
    </View>
  );
}

function CardOverlay() {
  const card = useFrame((s) => s.card);
  const insets = useSafeAreaInsets();
  const close = () => showCard(null);
  const overBar = card?.kind === "agents" || card?.kind === "drafts";
  return (
    <GlassPopover
      visible={card !== null}
      bottom={insets.bottom + TABS_HEIGHT + (overBar ? 62 : 10)}
      align={card ? cardAlignment(card) : "left"}
      onClose={close}
    >
      {card ? <RecentsCard card={card} close={close} /> : null}
    </GlassPopover>
  );
}

/** A chat that finished while you were elsewhere: tap to open it. */
function FinishedNotice() {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const finished = useFrame((s) => s.finished);
  const runs = useChats((s) => s.runs);
  const chat = useChats((s) => s.conversations.find((c) => c.id === finished));
  const before = useRef(runs);

  useEffect(() => {
    const done = Object.keys(before.current).find(
      (id) => !runs[id] && pathname !== `/agents/${id}`,
    );
    before.current = runs;
    if (!done) return;
    const found = useChats.getState().conversations.find((c) => c.id === done);
    if (found && !isBlank(found)) showFinished(done);
  }, [runs, pathname]);

  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => showFinished(null), 4000);
    return () => clearTimeout(timer);
  }, [finished]);

  if (!chat || pathname === `/agents/${chat.id}`) return null;
  return (
    <Animated.View
      entering={SlideInDown.springify().damping(22).stiffness(240)}
      exiting={SlideOutDown.duration(180)}
      style={{ position: "absolute", left: 0, right: 0, bottom: insets.bottom + TABS_HEIGHT + 76 }}
    >
      <Toast
        text={`${chat.title} · Done`}
        icon="checkmark.circle"
        onPress={() => {
          showFinished(null);
          openChat(chat.id);
        }}
      />
    </Animated.View>
  );
}
