import { rowList, decodeRow, optionalString, strings, ownValue } from "./rows.ts";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { readableItems } from "@otter/shared/schema";
import { read } from "./gateway.ts";

import * as Effect from "effect/Effect";
import {
  logger,
  type AgentActivity,
  type ApprovalRequest,
  type ChatProvider,
  type ChatQuestion,
  type Emit,
} from "@otter/core/extension-kit";
import { CHOICES, DECISIONS, descends, ownsRun, sessionName, type Turn } from "./run-state.ts";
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

const decodeAllowed = S.decodeUnknownSync(strings);

function pendingSessionApproval(
  snapshot: Payload,
): { kind: string; approval: ApprovalRequest } | undefined {
  if (typeof snapshot.id !== "string" || snapshot.status !== "pending") return undefined;
  const presentation = Option.getOrUndefined(decodeRow(snapshot.presentation)) ?? {};
  const kind = String(presentation.kind);
  const presented = ownValue(PRESENTED_APPROVALS, kind)?.(presentation);
  if (!presented) return undefined;
  const allowed = decodeAllowed(presentation.allowedDecisions);
  const choices = allowed.flatMap((decision) => CHOICES[decision] ?? []);
  return { kind, approval: { id: snapshot.id, ...presented, choices } };
}

const decodeQuestionRows = S.decodeUnknownSync(
  rowList.pipe(S.catchDecoding(() => Effect.succeed(Option.some([])))),
);

const decodeOptions = S.decodeUnknownSync(
  readableItems(S.Struct({ label: S.String, description: optionalString })).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some([]))),
  ),
);

function questionOf(id: string, record: Payload): ChatQuestion {
  return {
    id: id,
    questions: decodeQuestionRows(record.questions).map((q) => ({
      id: String(q.questionId),
      header: String(q.header ?? ""),
      question: String(q.question ?? ""),
      options: decodeOptions(q.options).map((o) => ({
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

const readApprovalReplay = read(
  S.Struct({
    approvalReplay: S.optional(
      S.Struct({
        approvals: S.optional(rowList).pipe(
          S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
        ),
      }),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  }),
);

const readApprovals = read(rowList);

const readQuestions = read(
  S.Struct({
    questions: S.optional(rowList).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);

export function createAsks(turns: Map<string, Turn>, activity: AgentActivity) {
  const approvals = new Map<
    string,
    { requestId: string; approval: ApprovalRequest; answering?: boolean; kind?: string }
  >();
  const questions = new Map<
    string,
    { requestId: string; question: ChatQuestion; answering?: boolean }
  >();

  function askExecApproval(turn: Turn, payload: Payload): void {
    const request = Option.getOrUndefined(decodeRow(payload.request)) ?? {};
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

  const askSessionApproval = Effect.fnUntraced(function* (
    turn: Turn,
    snapshot: Payload,
    source: unknown,
  ): Effect.fn.Return<void> {
    const pending = pendingSessionApproval(snapshot);
    if (!pending || approvals.has(pending.approval.id)) return;
    const { kind, approval } = pending;
    approvals.set(approval.id, { requestId: turn.requestId, approval, kind });
    if (typeof source === "string" && source !== turn.sessionKey) {
      turn.descendants.set(source, Effect.succeed(true));
      approval.reason = `Asked by ${yield* sessionName(turn, source)}`;
    }
    if (approvals.get(approval.id)?.approval !== approval) return;
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  });

  const askQuestion = Effect.fnUntraced(function* (
    turn: Turn,
    record: Payload,
  ): Effect.fn.Return<void> {
    if (!isPendingQuestion(record)) return;
    if (record.sessionKey === turn.sessionKey) {
      if (record.runId && !ownsRun(turn, record.runId)) return;
    } else if (!(yield* descends(turn, record.sessionKey))) return;
    if (turns.get(turn.requestId) !== turn || questions.has(record.id)) return;
    const question = questionOf(record.id, record);
    questions.set(question.id, { requestId: turn.requestId, question });
    turn.emit({ requestId: turn.requestId, type: "question", question });
  });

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
      const snapshot = Option.getOrUndefined(decodeRow(payload.approval)) ?? {};
      if (payload.phase === "pending")
        activity.run(askSessionApproval(turn, snapshot, payload.sourceSessionKey));
      else approvalResolved(turn, snapshot.id);
    },
    "exec.approval.requested"(turn, payload) {
      if (!turn.sessionApprovals) askExecApproval(turn, payload);
    },
    "exec.approval.resolved": (turn, payload) => approvalResolved(turn, payload.id),
    "question.requested": (turn, payload) => activity.run(askQuestion(turn, payload)),
    "question.resolved": (turn, payload) => questionResolved(turn, payload.id),
  };

  const subscribeWithApprovals = Effect.fnUntraced(function* (
    turn: Turn,
  ): Effect.fn.Return<Payload[] | null> {
    const subscribed = yield* turn.gateway.client
      .request("sessions.messages.subscribe", {
        key: turn.sessionKey,
        includeApprovals: true,
      })
      .pipe(readApprovalReplay)
      .pipe(Effect.catch(() => Effect.succeed(null)));
    return subscribed && (subscribed.approvalReplay?.approvals ?? []);
  });

  function subscribeWithoutApprovals(turn: Turn): void {
    activity.run(
      turn.gateway.client
        .request("sessions.messages.subscribe", { key: turn.sessionKey })
        .pipe(
          Effect.catch(() =>
            Effect.sync(() => logger.info("agent", "openclaw transcript watch failed")),
          ),
        ),
    );
  }

  const watchSession = Effect.fnUntraced(function* (turn: Turn): Effect.fn.Return<void> {
    const { client } = turn.gateway;
    const sessionApprovals = yield* subscribeWithApprovals(turn);
    if (turns.get(turn.requestId) !== turn || client !== turn.gateway.client) return;
    turn.sessionApprovals = sessionApprovals !== null;
    if (!sessionApprovals) subscribeWithoutApprovals(turn);
    const [execApprovals, pendingQuestions] = yield* Effect.all(
      [
        sessionApprovals
          ? Effect.succeed<Payload[]>([])
          : client
              .request("exec.approval.list", {})
              .pipe(readApprovals)
              .pipe(Effect.catch(() => Effect.succeed<Payload[]>([]))),
        client
          .request("question.list", {})
          .pipe(readQuestions)
          .pipe(Effect.catch(() => Effect.succeed({ questions: [] }))),
      ],
      { concurrency: "unbounded" },
    );
    if (turns.get(turn.requestId) !== turn || client !== turn.gateway.client) return;
    for (const payload of execApprovals)
      if (!approvals.has(String(payload.id))) askExecApproval(turn, payload);
    yield* Effect.all(
      [
        ...(sessionApprovals ?? []).map((snapshot) =>
          askSessionApproval(turn, snapshot, snapshot.sourceSessionKey),
        ),
        ...(pendingQuestions.questions ?? []).map((record) => askQuestion(turn, record)),
      ],
      { concurrency: "unbounded" },
    );
  });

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
    respondApproval(requestId, approvalId, decision) {
      return Effect.gen(function* () {
        const turn = turns.get(requestId);
        const owner = approvals.get(approvalId);
        if (!turn || owner?.requestId !== requestId || owner.answering) return;
        owner.answering = true;
        try {
          yield* turn.gateway.client.request(
            owner.kind ? "approval.resolve" : "exec.approval.resolve",
            {
              id: approvalId,
              decision: DECISIONS[decision],
              ...(owner.kind ? { kind: owner.kind } : {}),
            },
          );
          approvalResolved(turn, approvalId);
        } finally {
          owner.answering = false;
        }
      });
    },

    answerQuestion(requestId, questionId, answers) {
      return Effect.gen(function* () {
        const turn = turns.get(requestId);
        const owner = questions.get(questionId);
        if (!turn || owner?.requestId !== requestId || owner.answering) return;
        owner.answering = true;
        try {
          yield* turn.gateway.client.request(
            "question.resolve",
            answers ? { id: questionId, answers: { answers } } : { id: questionId, cancel: true },
          );
          questionResolved(turn, questionId);
        } finally {
          owner.answering = false;
        }
      });
    },
  };

  return { eventHandlers, watchSession, repeat, withdraw, methods };
}

export type Asks = ReturnType<typeof createAsks>;
