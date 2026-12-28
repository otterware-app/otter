import { useAgentProviders } from "../../client/agent-providers.ts";
import type { AgentId } from "../../client/api.ts";
import type { ReceivedItem } from "../../client/chat-runs.ts";
import { senderName, useSourceChat } from "../../client/transcript.ts";
import { openChat } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { router } from "expo-router";
import { createContext, use } from "react";
import { Pressable, View } from "react-native";

/** The chat its transcript is of. */
export const ReceivedInContext = createContext<{ chatId: string; provider: AgentId }>({
  chatId: "",
  provider: "",
});

/** What another chat or a scheduled task sent the agent, on the agent's side: all of it is in a sheet. */
export function ReceivedMessage({ item, turnId }: { item: ReceivedItem; turnId: string }) {
  const theme = useTheme();
  const { chatId, provider } = use(ReceivedInContext);
  const agents = useAgentProviders().data;
  const { sender, text, id } = item;
  const source = useSourceChat(provider, sender.sessionId);
  const name = senderName(sender, provider, agents);
  return (
    <View
      style={{
        alignSelf: "flex-start",
        maxWidth: "100%",
        gap: 2,
        paddingHorizontal: 12,
        paddingVertical: 8,
        marginBottom: 3,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: alpha(theme.colors.border, 0.7),
      }}
    >
      <Pressable
        accessibilityRole={source ? "link" : "text"}
        accessibilityLabel={name}
        accessibilityHint={source ? `Opens ${source.title}` : undefined}
        disabled={!source}
        hitSlop={8}
        onPress={() => {
          if (!source) return;
          haptics.tap();
          openChat(source.id);
        }}
        style={{ flexDirection: "row", alignItems: "center", gap: 5 }}
      >
        <Icon
          name={sender.scheduled ? "clock" : "bubble.left.and.bubble.right"}
          size={12}
          color="mutedForeground"
        />
        <Text size="xs" weight="medium" color="mutedForeground" numberOfLines={1}>
          {name}
        </Text>
        {source ? (
          <Icon name="chevron.right" size={9} weight="semibold" color="faintForeground" />
        ) : null}
      </Pressable>
      {text ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Shows the whole message"
          onPress={() => {
            haptics.tap();
            router.push({
              pathname: "/agents/[id]/received",
              params: { id: chatId, turn: turnId, item: id ?? "" },
            });
          }}
        >
          <Text size="sm" numberOfLines={2}>
            {text}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
