import {
  logger,
  type ApprovalRequest,
  type ChatProvider,
  type ChatQuestion,
  type Emit,
} from "@otter/core/extension-kit";
import { CHOICES, DECISIONS, descends, ownsRun, sessionName, type Turn } from "./run-state.ts";
import { ownValue } from "./rows.ts";
import type { OpenClawSettings } from "./settings.ts";

type Provider = Required<ChatProvider<OpenClawSettings>>;
type Payload = Record<string, unknown>;
type PresentedApproval = Pick<ApprovalRequest, "kind" | "title" | "detail">;

const textOrNone = (value: unknown): string | undefined => String(value ?? "") || undefined;

const PRESENTED_APPROVALS: Record<string, (presentation: Payload) => PresentedApproval> = {
  exec: ({ commandText }) => ({
    kind: "command",
    title: "Command approval",
    detail: textOrNone(commandText),
  }),
  plugin: ({ title, description }) => ({
    kind: "tool",
    title: textOrNone(title) ?? "Tool approval",
    detail: textOrNone(description),
  }),
  "system-agent": ({ description }) => ({
    kind: "tool",
    title: "Make a change to OpenClaw",
    detail: textOrNone(description),
  }),
};

function pendingSessionApproval(
  snapshot: Payload,
): { kind: string; approval: ApprovalRequest } | undefined {
  if (typeof snapshot.id !== "string" || snapshot.status !== "pending") return undefined;
  const presentation = (snapshot.presentation ?? {}) as Payload;
  const kind = String(presentation.kind);
  const presented = ownValue(PRESENTED_APPROVALS, kind)?.(presentation);
  if (!presented) return undefined;
  const allowed = (presentation.allowedDecisions ?? []) as string[];
  const choices = allowed.flatMap((decision) => CHOICES[decision] ?? []);
  return { kind, approval: { id: snapshot.id, ...presented, choices } };
}

function questionOf(id: string, record: Payload): ChatQuestion {
  return {
    id: id,
    questions: ((record.questions ?? []) as Record<string, unknown>[]).map((q) => ({
      id: String(q.questionId),
      header: String(q.header ?? ""),
      question: String(q.question ?? ""),
      options: ((q.options ?? []) as { label: string; description?: string }[]).map((o) => ({
        label: o.label,
        ...(o.description ? { description: o.description } : {}),
      })),
      multiSelect: q.multiSelect === true,
      secret: q.isSecret === true,
    })),
    expiresAt: Number(record.expiresAtMs) || 0,
  };
}

const isPendingQuestion = (
  record: Payload,
): record is Payload & { id: string; sessionKey: string } =>
  typeof record.id === "string" &&
  typeof record.sessionKey === "string" &&
  record.status === "pending";

export function createAsks(turns: Map<string, Turn>) {
  const approvals = new Map<
    string,
    { requestId: string; approval: ApprovalRequest; kind?: string }
  >();
  const questions = new Map<string, { requestId: string; question: ChatQuestion }>();

  function askExecApproval(turn: Turn, payload: Payload): void {
    const request = (payload.request ?? {}) as Payload;
    if (request.sessionKey !== turn.sessionKey || typeof payload.id !== "string") return;
    const approval: ApprovalRequest = {
      id: payload.id,
      kind: "command",
      title: "Command approval",
      detail: textOrNone(request.command ?? request.commandPreview),
      choices: ["once", "always", "deny"],
    };
    approvals.set(approval.id, { requestId: turn.requestId, approval });
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  async function askSessionApproval(turn: Turn, snapshot: Payload, source: unknown): Promise<void> {
    const pending = pendingSessionApproval(snapshot);
    if (!pending || approvals.has(pending.approval.id)) return;
    const { kind, approval } = pending;
    approvals.set(approval.id, { requestId: turn.requestId, approval, kind });
    if (typeof source === "string" && source !== turn.sessionKey) {
      turn.descendants.set(source, Promise.resolve(true));
      approval.reason = `Asked by ${await sessionName(turn, source)}`;
    }
    if (approvals.get(approval.id)?.approval !== approval) return;
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  async function askQuestion(turn: Turn, record: Payload): Promise<void> {
    if (!isPendingQuestion(record)) return;
    if (record.sessionKey === turn.sessionKey) {
      if (record.runId && !ownsRun(turn, record.runId)) return;
    } else if (!(await descends(turn, record.sessionKey))) return;
    if (questions.has(record.id)) return;
    const question = questionOf(record.id, record);
    questions.set(question.id, { requestId: turn.requestId, question });
    turn.emit({ requestId: turn.requestId, type: "question", question });
  }

  function approvalResolved({ requestId, emit }: Turn, id: unknown): void {
    if (typeof id === "string" && approvals.delete(id))
      emit({ requestId, type: "approvalResolved", approvalId: id });
  }

  function questionResolved({ requestId, emit }: Turn, id: unknown): void {
    if (typeof id === "string" && questions.delete(id))
      emit({ requestId, type: "questionResolved", questionId: id });
  }

  const eventHandlers: Record<string, (turn: Turn, payload: Payload) => void> = {
    "session.approval"(turn, payload) {
      if (payload.sessionKey !== turn.sessionKey) return;
      const snapshot = (payload.approval ?? {}) as Payload;
      if (payload.phase === "pending")
        void askSessionApproval(turn, snapshot, payload.sourceSessionKey);
      else approvalResolved(turn, snapshot.id);
    },
    "exec.approval.requested"(turn, payload) {
      if (!turn.sessionApprovals) askExecApproval(turn, payload);
    },
    "exec.approval.resolved": (turn, payload) => approvalResolved(turn, payload.id),
    "question.requested": (turn, payload) => void askQuestion(turn, payload),
    "question.resolved": (turn, payload) => questionResolved(turn, payload.id),
  };

  async function subscribeWithApprovals(turn: Turn): Promise<Payload[] | null> {
    const subscribed = await turn.gateway.client
      .request<{ approvalReplay?: { approvals?: Payload[] } }>("sessions.messages.subscribe", {
        key: turn.sessionKey,
        includeApprovals: true,
      })
      .catch(() => null);
    return subscribed && (subscribed.approvalReplay?.approvals ?? []);
  }

  function subscribeWithoutApprovals(turn: Turn): void {
    void turn.gateway.client
      .request("sessions.messages.subscribe", { key: turn.sessionKey })
      .catch((error: unknown) =>
        logger.info("agent", "openclaw transcript watch failed", { error: String(error) }),
      );
  }

  async function watchSession(turn: Turn): Promise<void> {
    const { client } = turn.gateway;
    const sessionApprovals = await subscribeWithApprovals(turn);
    turn.sessionApprovals = sessionApprovals !== null;
    if (!sessionApprovals) subscribeWithoutApprovals(turn);
    const [execApprovals, pendingQuestions] = await Promise.all([
      sessionApprovals
        ? []
        : client.request<Payload[]>("exec.approval.list", {}).catch((): Payload[] => []),
      client
        .request<{ questions?: Payload[] }>("question.list", {})
        .catch(() => ({ questions: [] })),
    ]);
    for (const payload of execApprovals)
      if (!approvals.has(String(payload.id))) askExecApproval(turn, payload);
    await Promise.all([
      ...(sessionApprovals ?? []).map((snapshot) =>
        askSessionApproval(turn, snapshot, snapshot.sourceSessionKey),
      ),
      ...(pendingQuestions.questions ?? []).map((record) => askQuestion(turn, record)),
    ]);
  }

  function repeat(requestId: string, emit: Emit): void {
    for (const { requestId: owner, approval } of approvals.values())
      if (owner === requestId) emit({ requestId, type: "approval", approval });
    for (const { requestId: owner, question } of questions.values())
      if (owner === requestId) emit({ requestId, type: "question", question });
  }

  function withdraw(turn: Turn): void {
    for (const [id, { requestId }] of approvals)
      if (requestId === turn.requestId) approvalResolved(turn, id);
    for (const [id, { requestId }] of questions)
      if (requestId === turn.requestId) questionResolved(turn, id);
  }

  const methods: Pick<Provider, "respondApproval" | "answerQuestion"> = {
    async respondApproval(requestId, approvalId, decision) {
      const turn = turns.get(requestId);
      const owner = approvals.get(approvalId);
      if (!turn || owner?.requestId !== requestId) return;
      await turn.gateway.client.request(owner.kind ? "approval.resolve" : "exec.approval.resolve", {
        id: approvalId,
        decision: DECISIONS[decision],
        ...(owner.kind ? { kind: owner.kind } : {}),
      });
      approvals.delete(approvalId);
      turn.emit({ requestId, type: "approvalResolved", approvalId });
    },

    async answerQuestion(requestId, questionId, answers) {
      const turn = turns.get(requestId);
      if (!turn || questions.get(questionId)?.requestId !== requestId) return;
      await turn.gateway.client.request(
        "question.resolve",
        answers ? { id: questionId, answers: { answers } } : { id: questionId, cancel: true },
      );
      questions.delete(questionId);
      turn.emit({ requestId, type: "questionResolved", questionId });
    },
  };

  return { eventHandlers, watchSession, repeat, withdraw, methods };
}

export type Asks = ReturnType<typeof createAsks>;
