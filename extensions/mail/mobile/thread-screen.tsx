import { getAccountColor, getAccountDisplayName } from "@otter/client/account-style";
import { count, track } from "@otter/client/usage";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { Button } from "@otter/ui-native/components/button";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useFullWidthMessages } from "@otter/otter-mail-mobile/extension-kit/settings/preferences";
import { CodeCard } from "./code-card.tsx";
import { folderActions } from "./folder-actions.ts";
import type { Mailbox } from "./mailboxes.ts";
import { useAgentsInstalled } from "./send-to-agent.ts";
import { type Conversation, type ThreadTarget } from "./thread/conversation.ts";
import { MessageCard } from "./thread/message-card.tsx";
import { ThreadPlaceholder } from "./thread/thread-placeholder.tsx";
import { ThreadToolbar } from "./thread/thread-toolbar.tsx";
import { useConversation } from "./thread/use-conversation.ts";
import { useThreadActions } from "./thread/use-thread-actions.ts";
import { useVerificationCode } from "./verification-code.ts";

export function ThreadScreen() {
  const params = useLocalSearchParams<Partial<ThreadTarget>>();
  const target: ThreadTarget = {
    ...params,
    account: params.account ?? "",
    label: params.label || "INBOX",
    thread: params.thread ?? "",
  };
  const { account, thread, message, error } = target;
  // The screen stays as it moves to the next conversation: each one is counted.
  useEffect(() => {
    if (!thread) return;
    track("first_conversation_opened");
    count("conversations_opened");
  }, [thread]);
  return (
    <Reader key={JSON.stringify([account, thread, thread ? "" : message, error])} target={target} />
  );
}

function Reader({ target }: { target: ThreadTarget }) {
  const state = useConversation(target);
  const { mailbox, threadData, missingNotice, result } = state;
  return (
    <View style={styles.fill}>
      <Stack.Screen
        options={{ title: "", headerBackButtonDisplayMode: "minimal", headerShadowVisible: false }}
      />
      {mailbox && threadData && !target.error ? (
        <ConversationView
          key={JSON.stringify([target.tap, mailboxPrincipal(mailbox.account)])}
          mailbox={mailbox}
          label={target.label}
          thread={threadData}
          retryMissing={missingNotice ? () => void result.refetch() : undefined}
        />
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.content}
        >
          <ThreadPlaceholder target={target} state={state} />
        </ScrollView>
      )}
    </View>
  );
}

function ConversationView({
  mailbox,
  label,
  thread,
  retryMissing,
}: {
  mailbox: Mailbox;
  label: string;
  thread: Conversation;
  retryMissing?: () => void;
}) {
  const theme = useTheme();
  const agents = useAgentsInstalled();
  const fullWidth = useFullWidthMessages();
  const { messages, summary, replyTo } = thread;
  const actions = useThreadActions(mailbox, label, summary);
  const verification = useVerificationCode(mailbox.account.id, replyTo);
  const { bin } = folderActions(label);
  return (
    <>
      <ThreadToolbar
        account={mailbox.account}
        label={label}
        thread={thread}
        actions={actions}
        agents={agents}
      />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
        {retryMissing ? (
          <View
            style={[
              styles.missingNotice,
              {
                backgroundColor: theme.colors.surfaceRaised,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text size="sm" color="mutedForeground" style={{ flex: 1 }}>
              The notified message isn&apos;t in this conversation yet.
            </Text>
            <Button title="Try again" size="sm" onPress={retryMissing} />
          </View>
        ) : null}
        <Text
          accessibilityRole="header"
          size="2xl"
          weight="semibold"
          lineBreakStrategyIOS="push-out"
          selectable
          style={styles.subject}
        >
          {messages[0]?.subject || "(No subject)"}
        </Text>
        <View style={styles.threadLabels}>
          <View style={[styles.mailboxDot, { backgroundColor: getAccountColor(mailbox.look) }]} />
          <Text size="body" color="mutedForeground">
            {getAccountDisplayName(mailbox.look)}
          </Text>
          {actions.labels
            .filter((label) => label.type === "user" && summary.threadLabelIds.includes(label.id))
            .map(({ id, name, color }) => (
              <Text
                key={id}
                size="xs"
                weight="medium"
                style={[
                  styles.label,
                  {
                    backgroundColor: alpha(
                      color?.backgroundColor ?? theme.colors.mutedForeground,
                      0.18,
                    ),
                  },
                ]}
              >
                {name.split("/").at(-1)}
              </Text>
            ))}
        </View>
        {verification && (
          <View style={{ marginHorizontal: 20 }}>
            <CodeCard code={verification} onTrash={bin ? undefined : () => actions.act("trash")} />
          </View>
        )}
        {messages.map((message) => (
          <MessageCard
            key={message.id}
            message={message}
            mailbox={mailbox}
            latest={message.id === summary.id}
            agents={agents}
            fullWidth={fullWidth}
            onCompose={actions.compose}
          />
        ))}
      </ScrollView>
    </>
  );
}
const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 8, gap: 8 },
  subject: { marginHorizontal: 20 },
  threadLabels: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginHorizontal: 20,
    marginBottom: 12,
  },
  mailboxDot: { width: 7, height: 7, borderRadius: 4 },
  label: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 9, overflow: "hidden" },
  missingNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 20,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
