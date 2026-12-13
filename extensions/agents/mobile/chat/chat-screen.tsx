import { canRunChat, openClawAgentId, useAgentProviders } from "../../client/agent-providers.ts";
import { agentNameOf } from "../../client/chat-list.ts";
import {
  isElsewhere,
  loadChat,
  showChat,
  useChats,
  watchChat,
  type Conversation,
} from "../../client/chat-store.ts";
import { Glass } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme } from "@otter/ui-native/theme";
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, type ComponentRef } from "react";
import { Pressable, StyleSheet, type TextInput, View } from "react-native";
import Animated, {
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";

import { useAskMorph } from "@otter/otter-agents-mobile/extension-kit/frame/ask-morph";
import { KeyboardDock } from "@otter/otter-agents-mobile/extension-kit/frame/keyboard-dock";
import { ChatHeader, leaveChat } from "./chat-header.tsx";
import { chatRouteAction } from "./chat-route.ts";
import { ChatPlaceholder, ReadOnlyChat } from "./chat-status.tsx";
import { ComposerPanelContext, useComposerPosition } from "./composer-panel.ts";
import { ChatFooter } from "./footer.tsx";
import { ChatTextContext } from "./markdown.tsx";
import { Transcript } from "./transcript.tsx";
import { useChatActions } from "./use-chat-actions.ts";
import { useTranscriptFind } from "./use-transcript-find.ts";
import { useTranscriptScroll } from "./use-transcript-scroll.ts";
import {
  leaveVoice,
  useVoice,
  VOICE_FOOT_HEIGHT,
  VOICE_SWAP,
  VoiceEnded,
  VoiceMode,
} from "./voice-mode.tsx";

export function ChatScreen() {
  const { id: routeId } = useLocalSearchParams<{ id: string }>();
  const replacedBy = useChats((s) => s.replacedIds[routeId]);
  const id = replacedBy ?? routeId;
  const chat = useChats((s) => s.conversations.find((c) => c.id === id));
  const ownerId = useChats((s) => s.owner?.id);
  const ready = useChats((s) => s.ready);
  const focused = useIsFocused();
  const exists = chat !== undefined;
  useEffect(() => {
    const action = chatRouteAction({ focused, ready, exists, replacedBy });
    if (action === "leave") leaveChat();
    else if (action) router.replace({ pathname: "/agents/[id]", params: { id: action.replace } });
  }, [focused, ready, exists, replacedBy]);
  useFocusEffect(
    useCallback(() => {
      if (!ownerId || !exists) return;
      watchChat(id);
      showChat(id);
      return () => {
        const state = useChats.getState();
        if (state.owner?.id === ownerId && state.watched === id) watchChat(null);
      };
    }, [id, ownerId, exists]),
  );
  const loaded = chat?.loaded;
  useEffect(() => {
    if (loaded === false) void loadChat(id);
  }, [loaded, id]);
  return chat ? <Chat key={JSON.stringify([ownerId, chat.id])} chat={chat} /> : null;
}

function Chat({ chat }: { chat: Conversation }) {
  const theme = useTheme();

  const id = chat.id;
  const morphing = useAskMorph((s) => s.morph?.chatId === id);
  const agents = useAgentProviders().data;
  const hydrating = useChats((s) => s.hydrating === id);
  const device = useChats((s) => s.device);
  const voice = useVoice((s) => s.open?.chatId === id);
  useEffect(() => () => leaveVoice(id), [id]);
  const composer = useRef<ComponentRef<typeof TextInput>>(null);
  const provider = agents?.providers.find((p) => p.id === chat.provider);
  const gatewayAgent = openClawAgentId(chat.sessionId);
  const name = agentNameOf(agents, chat.provider, gatewayAgent);
  const canWrite = !isElsewhere(chat, device) && canRunChat(provider, chat.sessionId);
  const canFork = Boolean(provider?.forks && chat.sessionId) && canWrite;
  const keyboard = useComposerPosition();
  const find = useTranscriptFind(chat);
  const scroll = useTranscriptScroll(chat, find, keyboard);
  const { open, quote, fork } = useChatActions(id, composer, find.end);
  const text = useMemo(
    () => ({ open, quote: canWrite ? quote : undefined, find: find.marks }),
    [open, canWrite, quote, find.marks],
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.canvas }}>
      <ChatHeader chat={chat} agents={agents} onFind={find.begin} />
      <ChatTextContext value={text}>
        <Transcript
          chat={chat}
          name={name}
          find={find}
          scroll={scroll}
          onFork={canFork ? fork : undefined}
        />
      </ChatTextContext>
      <ChatPlaceholder chat={chat} hydrating={hydrating} />
      <KeyboardDock
        style={StyleSheet.absoluteFill}
        pointerEvents="box-none"
        clearance={keyboard.clearance}
      >
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
          <VoiceEnded chatId={id} />
          {chat.turns.length > 0 && !voice ? (
            <JumpToLatest atEnd={scroll.atEnd} onPress={scroll.jump} />
          ) : null}
          <View style={{ paddingBottom: keyboard.bottom }} onLayout={scroll.measureFooter}>
            {voice ? (
              <View style={{ height: VOICE_FOOT_HEIGHT }} />
            ) : canWrite ? (
              // The composer sinks away as a call takes its place, and comes back as it ends.
              <Animated.View
                entering={
                  morphing
                    ? undefined
                    : SlideInDown.duration(VOICE_SWAP.duration).easing(VOICE_SWAP.easing)
                }
                exiting={SlideOutDown.duration(VOICE_SWAP.duration).easing(VOICE_SWAP.easing)}
              >
                <ComposerPanelContext value={keyboard.panel}>
                  <ChatFooter chatId={id} input={composer} />
                </ComposerPanelContext>
              </Animated.View>
            ) : (
              <ReadOnlyChat chat={chat} agents={agents} />
            )}
          </View>
        </View>
      </KeyboardDock>
      {voice ? <VoiceMode chatId={id} /> : null}
    </View>
  );
}

function JumpToLatest({ atEnd, onPress }: { atEnd: SharedValue<boolean>; onPress: () => void }) {
  const shown = useAnimatedStyle(() => ({ display: atEnd.get() ? "none" : "flex" }));
  return (
    <Animated.View style={[{ alignItems: "center", paddingBottom: 8 }, shown]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Jump to latest"
        onPress={() => {
          haptics.tap();
          onPress();
        }}
      >
        <Glass
          shape="circle"
          interactive
          style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="chevron.down" size={14} weight="semibold" />
        </Glass>
      </Pressable>
    </Animated.View>
  );
}
