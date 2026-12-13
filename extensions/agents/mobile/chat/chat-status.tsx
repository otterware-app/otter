import { canStartChat, disabledAgents, openClawAgentId } from "../../client/agent-providers.ts";
import type { ProvidersState } from "../../client/api.ts";
import {
  canReconnect,
  isBlank,
  isElsewhere,
  reconnectChat,
  reconnectTargets,
  useChats,
  type Conversation,
} from "../../client/chat-store.ts";
import { Button } from "@otter/ui-native/components/button";
import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { router } from "expo-router";
import { ActionSheetIOS, Alert, Pressable, View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import { useChatAgent } from "./chat-agent.ts";
import { useVoiceGreeting } from "./voice-mode.tsx";

export function ChatPlaceholder({ chat, hydrating }: { chat: Conversation; hydrating: boolean }) {
  const { id: agent, provider, gatewayAgent, label } = useChatAgent(chat.id);
  const greeting = useVoiceGreeting(chat.id);
  if (!chat.loaded || hydrating)
    return (
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          inset: 0,
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <Spinner />
        {hydrating ? (
          <Text size="sm" color="mutedForeground">
            Loading this session from {provider?.name ?? "Agent"}…
          </Text>
        ) : null}
      </View>
    );
  if (!isBlank(chat)) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        inset: 0,
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        paddingHorizontal: 32,
        paddingBottom: 80,
      }}
    >
      {greeting ? <AgentAvatar agent={agent} gatewayAgent={gatewayAgent} size={28} /> : null}
      <Text size="2xl" weight="medium" style={{ fontSize: 26, letterSpacing: -0.5 }}>
        {greeting ?? "What can I help with?"}
      </Text>
      {greeting ? null : (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: "/agents/[id]/model", params: { id: chat.id } })}
          style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
        >
          <AgentAvatar agent={agent} gatewayAgent={gatewayAgent} size={18} />
          <Text size="sm" color="mutedForeground">
            {provider ? `with ${label}` : "Add an agent in Settings › Agents"}
          </Text>
          <Icon name="chevron.right" size={10} weight="semibold" color="mutedForeground" />
        </Pressable>
      )}
    </View>
  );
}

/** Why this chat only reads here, and where it goes on (ChatScreen.swift's `readOnly`). */
export function ReadOnlyChat({
  chat,
  agents,
}: {
  chat: Conversation;
  agents: ProvidersState | undefined;
}) {
  const device = useChats((s) => s.device);
  const running = useChats((s) => Boolean(s.runs[chat.id]));
  const provider = agents?.providers.find((p) => p.id === chat.provider);
  const other = agents?.others.find((o) => o.id === chat.provider);
  const name = provider?.name ?? other?.name ?? "its agent";
  const settings = () =>
    provider
      ? router.navigate({ pathname: "/settings/agents/[id]", params: { id: provider.id } })
      : router.navigate("/settings/agents");
  let text: string;
  let action: { title: string; onPress: () => void } | null = null;
  if (isElsewhere(chat, device)) {
    text = `This chat ran in ${name} on ${chat.device?.name ?? "a Mac"}. Continue it there.`;
  } else if (isBlank(chat) && !provider) {
    text = "Chats run on your agents. Add one in Settings › Agents.";
    action = { title: "Open Settings", onPress: settings };
  } else if (provider) {
    const agent = openClawAgentId(chat.sessionId);
    const enabled =
      provider.enabled &&
      (agent ? !disabledAgents(provider).includes(agent) : canStartChat(provider));
    text = enabled
      ? `${name} isn't connected on this iPhone.`
      : `${name} is turned off on this iPhone.`;
    action = {
      title: enabled && provider.kind === "openclaw" ? "Connect on this iPhone" : "Open Settings",
      onPress: settings,
    };
  } else if (!other) {
    text = "This chat's agent was removed.";
    if (agents && !running && canReconnect({ runs: {}, device }, chat, agents.providers))
      action = { title: "Reconnect agent", onPress: () => reconnect(chat, agents) };
  } else {
    text = `This chat runs on ${name}, which this iPhone can't reach.`;
  }
  return (
    <View style={{ alignItems: "center", gap: 10, paddingHorizontal: 28, paddingVertical: 14 }}>
      <Text size="sm" color="mutedForeground" style={{ textAlign: "center" }}>
        {text}
      </Text>
      {action ? (
        <Button
          title={action.title}
          variant="secondary"
          size="sm"
          style={{ alignSelf: "center" }}
          onPress={action.onPress}
        />
      ) : null}
    </View>
  );
}

/** ReconnectAgentSheet.swift as the system's sheet of choices: the OpenClaw gateways that work here. */
function reconnect(chat: Conversation, agents: ProvidersState) {
  const gateways = reconnectTargets(agents.providers);
  if (gateways.length === 0) {
    Alert.alert(
      "Reconnect agent",
      "Connect the OpenClaw gateway this chat ran on, then come back here.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Open Settings", onPress: () => router.navigate("/settings/agents") },
      ],
    );
    return;
  }
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: "Reconnect agent",
      message: "Choose the OpenClaw gateway this chat ran on. Its session and messages stay.",
      options: [...gateways.map((g) => g.name), "Cancel"],
      cancelButtonIndex: gateways.length,
    },
    (index) => {
      const gateway = gateways[index];
      if (!gateway) return;
      reconnectChat(chat.id, gateway).catch((error: unknown) =>
        Alert.alert("Couldn't reconnect", error instanceof Error ? error.message : String(error)),
      );
    },
  );
}
