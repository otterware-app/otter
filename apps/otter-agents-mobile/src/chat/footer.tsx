import { useChats } from "@otter/client/agents/chat-store";
import { runRequests } from "@otter/client/agents/composer";
import { EdgeFade } from "@otter/ui-native/components/glass";
import { memo, use, useEffect, type ComponentRef, type RefObject } from "react";
import { View, type TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApprovalCard, QuestionCard } from "./ask-cards.tsx";
import { useChatAgent } from "./chat-agent.ts";
import { Composer } from "./composer.tsx";
import { ComposerPanelContext } from "./composer-panel.ts";
import { WorkingControl } from "./working-control.tsx";

/**
 * Under a chat's transcript: the composer, what the agent asks of you and the queue
 * (Composer.swift, AskCards.swift). The chat screen places it, keeps it over the keyboard and
 * pads it from the bottom edge; it draws from its top edge to the end of its own content.
 */
export const ChatFooter = memo(function ChatFooter({
  chatId,
  input,
}: {
  chatId: string;
  input: RefObject<ComponentRef<typeof TextInput> | null>;
}) {
  const run = useChats((s) => s.runs[chatId]) ?? null;
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const asks = runRequests(run, { approvals, questions });
  const agent = useChatAgent(chatId).label;
  const approval = asks.approvals[0];
  const question = asks.questions[0];
  const asking = Boolean(approval || question);
  const { setOpen } = use(ComposerPanelContext);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (asking) setOpen(false);
  }, [asking, setOpen]);
  return (
    <View>
      <EdgeFade
        edge="bottom"
        height={insets.bottom + 84}
        strength={0.94}
        style={{ bottom: -insets.bottom }}
      />
      <WorkingControl chatId={chatId} />
      {approval ? (
        <ApprovalCard
          key={JSON.stringify([approval.requestId, approval.approval.id])}
          chatId={chatId}
          agent={agent}
          pending={approval}
          count={asks.approvals.length}
        />
      ) : question ? (
        <QuestionCard
          key={JSON.stringify([question.requestId, question.question.id])}
          agent={agent}
          pending={question}
          count={asks.questions.length}
        />
      ) : (
        <Composer chatId={chatId} input={input} />
      )}
    </View>
  );
});
