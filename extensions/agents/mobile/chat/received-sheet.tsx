import { useAgentProviders } from "../../client/agent-providers.ts";
import { isReceived } from "../../client/chat-runs.ts";
import { useChats } from "../../client/chat-store.ts";
import { senderName } from "../../client/transcript.ts";
import { Sheet } from "@otter/ui-native/components/sheet";
import { Text } from "@otter/ui-native/components/text";
import { router, useLocalSearchParams } from "expo-router";

import { ChatMarkdown } from "./markdown.tsx";

/** All of what someone else sent the chat's agent. */
export function ReceivedSheet() {
  const params = useLocalSearchParams<{ id: string; turn: string; item: string }>();
  const chat = useChats((s) => s.conversations.find((c) => c.id === params.id));
  const agents = useAgentProviders().data;
  const item = chat?.turns
    .find((turn) => turn.id === params.turn)
    ?.items?.filter(isReceived)
    .find((received) => (received.id ?? "") === params.item);
  return (
    <Sheet
      title={chat && item ? senderName(item.sender, chat.provider, agents) : "Message"}
      cancelLabel="Close"
      onCancel={() => router.back()}
    >
      {item ? (
        <ChatMarkdown markdown={item.text} />
      ) : (
        <Text size="sm" color="mutedForeground" style={{ textAlign: "center" }}>
          This message isn't in the chat any more.
        </Text>
      )}
    </Sheet>
  );
}
