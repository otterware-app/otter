import { useState } from "react";
import { ApprovalCard } from "./approval-card";
import { QuestionCard } from "./question-card";
import type { Pending } from "./pending-card";
import { answerQuestion, respondApproval } from "@otter/client/agents/chat-store";

export function PendingRequest({
  request,
  agent,
  pendingCount,
  onCancel,
}: {
  request: Pending;
  agent: string;
  pendingCount: number;
  onCancel: () => void;
}) {
  const [responding, setResponding] = useState(false);
  const submit = (result: Promise<void>) => {
    setResponding(true);
    void result.finally(() => setResponding(false));
  };
  return "approval" in request ? (
    <ApprovalCard
      agent={agent}
      approval={request.approval}
      pendingCount={pendingCount}
      responding={responding}
      onRespond={(decision) => submit(respondApproval(request, decision))}
      onCancel={onCancel}
    />
  ) : (
    <QuestionCard
      agent={agent}
      question={request.question}
      pendingCount={pendingCount}
      responding={responding}
      onAnswer={(answers) => submit(answerQuestion(request, answers))}
    />
  );
}
