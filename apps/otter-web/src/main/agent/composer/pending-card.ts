import type { runRequests } from "@otter/client/agents/composer";

type Requests = ReturnType<typeof runRequests>;
export type Pending = Requests["approvals"][number] | Requests["questions"][number];

export function pendingCard({ approvals, questions }: Requests) {
  const request = approvals.at(0) ?? questions.at(0);
  if (!request) return null;
  const approval = "approval" in request;
  return {
    request,
    key: JSON.stringify(
      approval
        ? [request.requestId, "approval", request.approval.id]
        : [request.requestId, "question", request.question.id],
    ),
    count: approval ? approvals.length : questions.length,
  };
}
