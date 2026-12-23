/**
 * A varys turn as Otter's chat shows it. varys streams a thread's turns as events (the SDK's
 * `threads.turn` for the turn a message of yours started, `threads.follow` for every run in a
 * thread, those the agent starts itself included), read from Live, which picks them up again
 * after a dropped connection. Here they become the chat's text, tool steps, approvals and
 * questions, and how the turn ended.
 */

import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";

import type { Approval, Question, TranscriptItem, TurnEvent, Varys } from "@generalpursuit/varys";
import {
  bindCallback,
  evaluate,
  attempt,
  providerFailure,
  TextStream,
  TOOL_OUTPUT_CHARS,
  logger,
  type ApprovalRequest,
  type ChatEvent,
  type ChatQuestion,
  type ChatSessionMessage,
  type Emit,
} from "@otter/core/extension-kit";

import { failed } from "./client.ts";
import { varysStep } from "./steps.ts";

export type Turn = {
  requestId: string;
  threadId: string;
  varys: Varys;
  /** Its agent's turns, where it's followed and what it asks waits. */
  turns: Turns;
  /** Where its events go; a run the agent started holds them until the chat follows it. */
  emit: Emit;
  text: TextStream;
};

/** How a turn ended, as its last event. */
export type End = Extract<ChatEvent, { type: "done" | "error" }>;

/** One agent's turns. */
export type Turns = {
  /** The turns of your messages this device follows, by request id. */
  following: Map<string, { turn: Turn; end: (end: End) => void }>;
  /** Approvals and questions waiting in a turn, by their inbox ids. */
  asks: Map<
    string,
    { requestId: string; ask: { approval: ApprovalRequest } | { question: ChatQuestion } }
  >;
};

export const newTurns = (): Turns => ({ following: new Map(), asks: new Map() });

/** Why the app stops following a turn that goes on (it quits): the chat picks it up again. */
export const DETACHED = "detached";

/** An item with its place in the transcript (an owner's message has none until it's admitted). */
export const placed = (item: TranscriptItem) => /^\d+$/.test(item.id);

export function newTurn(
  turns: Turns,
  requestId: string,
  threadId: string,
  varys: Varys,
  emit: Emit,
): Turn {
  const turn: Turn = {
    requestId,
    threadId,
    varys,
    turns,
    emit,
    text: new TextStream(requestId, (event) => turn.emit(event)),
  };
  return turn;
}

export function approvalOf(approval: Approval): ApprovalRequest {
  const fields = approval.presentation.fields.map((f) => `${f.label}: ${f.value}`).join("\n");
  return {
    id: approval.id,
    kind: "tool",
    title: approval.headline,
    detail: fields || approval.input,
    reason: approval.why,
    // "Allow in this thread" only where varys offers it.
    choices: approval.offer ? ["once", "session", "deny"] : ["once", "deny"],
  };
}

/** A varys question is asked in words and answered in words. */
export function questionOf(question: Question): ChatQuestion {
  return {
    id: question.id,
    questions: [
      {
        id: question.id,
        header: "",
        question: question.text,
        options: [],
        multiSelect: false,
        secret: false,
      },
    ],
    expiresAt: question.deadline ? Date.parse(question.deadline) : 0,
  };
}

const output = (text: string, failed: boolean) =>
  text.slice(-TOOL_OUTPUT_CHARS) || (failed ? "(failed)" : "(done)");

function ask(turn: Turn, item: Approval | Question): void {
  const { requestId } = turn;
  const { asks } = turn.turns;
  if (item.type === "approval") {
    const approval = approvalOf(item);
    asks.set(approval.id, { requestId, ask: { approval } });
    turn.emit({ requestId, type: "approval", approval });
  } else {
    const question = questionOf(item);
    asks.set(question.id, { requestId, ask: { question } });
    turn.emit({ requestId, type: "question", question });
  }
}

/** What a turn asked no longer waits: answered here or elsewhere, or withdrawn. */
export function resolved(turn: Turn, id: string): void {
  const { asks } = turn.turns;
  const waiting = asks.get(id);
  if (!waiting) return;
  asks.delete(id);
  const { requestId } = turn;
  turn.emit(
    "approval" in waiting.ask
      ? { requestId, type: "approvalResolved", approvalId: id }
      : { requestId, type: "questionResolved", questionId: id },
  );
}

/** One of a turn's events in the chat; how the turn ended, once it says. */
export function onTurnEvent(turn: Turn, event: TurnEvent): End | undefined {
  const { requestId, text } = turn;
  switch (event.type) {
    case "message":
      // A message sent into the run (a steer): what follows is a new reply.
      text.start();
      return undefined;
    case "text":
      text.append(event.delta);
      return undefined;
    case "answer":
      text.snapshot(event.answer.text);
      text.start();
      return undefined;
    case "step":
      turn.emit({ requestId, type: "tool", id: event.call.callId, step: varysStep(event.call) });
      return undefined;
    case "result":
      turn.emit({
        requestId,
        type: "toolResult",
        id: event.result.callId,
        output: output(event.result.text, event.result.failed),
      });
      return undefined;
    case "note":
      // What the agent wrote here from another thread (a routine's report); the rest of what it
      // was told (your answer to a question, a summary of older messages) shows elsewhere.
      if (event.note.from) {
        text.start();
        text.snapshot(event.note.text);
        text.start();
      }
      return undefined;
    case "approval":
      ask(turn, event.approval);
      return undefined;
    case "question":
      ask(turn, event.question);
      return undefined;
    case "approvalResolved":
    case "questionResolved":
      resolved(turn, event.id);
      return undefined;
    // The run stopped to ask you (its approval or question shows "Waiting for you"), and goes on
    // with a reply of its own once you've answered.
    case "waiting":
    case "resumed":
      text.start();
      return undefined;
    case "done":
      return { requestId, type: "done", responseId: null };
    case "stopped":
      return { requestId, type: "error", message: "cancelled" };
    case "failed":
      return { requestId, type: "error", message: failed(event) };
    case "started":
      return undefined;
  }
}

/** Ends a turn here: what it asked of you no longer waits, then how it ended. */
export function endTurn(turn: Turn, end: End): void {
  for (const [id, { requestId }] of turn.turns.asks)
    if (requestId === turn.requestId) resolved(turn, id);
  turn.emit(end);
}

// A resumed background run has no message receipt. Both subscriptions end on the same events.
const follow = Effect.fn("Varys.follow")(function* (turn: Turn, source: "message" | "agent") {
  const { requestId, threadId, varys } = turn;
  const { following } = turn.turns;
  const result = yield* Deferred.make<End>();
  const done = (end: End) => {
    Deferred.doneUnsafe(result, Effect.succeed(end));
  };
  const receive = bindCallback((event: TurnEvent) => {
    if (Deferred.isDoneUnsafe(result)) return;
    const end = onTurnEvent(turn, event);
    if (end) done(end);
  });
  return yield* Effect.acquireUseRelease(
    evaluate(() =>
      source === "message"
        ? varys.threads.turn(threadId, requestId, receive)
        : varys.threads.follow(threadId, receive),
    ),
    (subscription) =>
      Effect.gen(function* () {
        following.set(requestId, { turn, end: done });
        const closed = Effect.gen(function* () {
          const stopped = yield* attempt<Awaited<typeof subscription.ended>>(
            () => subscription.ended,
          );
          if (stopped.isOk()) return { requestId, type: "error", message: DETACHED } as const;
          const { code } = stopped.error;
          logger.info("agent", "varys turn not followed", { requestId, code });
          const message = code === "closed" ? DETACHED : failed(stopped.error);
          return { requestId, type: "error", message } as const;
        });
        return yield* Effect.raceFirst(Deferred.await(result), closed);
      }),
    (subscription) =>
      Effect.sync(() => {
        if (following.get(requestId)?.turn === turn) following.delete(requestId);
        subscription.close();
      }),
  );
});

export const followTurn = Effect.fnUntraced(function* (
  turn: Turn,
  source: "message" | "agent" = "message",
) {
  endTurn(turn, yield* follow(turn, source).pipe(Effect.mapError(providerFailure)));
});

/** A thread's items as a chat's messages: your messages, its replies with their tool steps. */
export function messagesOf(items: readonly TranscriptItem[]): ChatSessionMessage[] {
  return items.flatMap((item): ChatSessionMessage[] => {
    switch (item.type) {
      case "message":
        return [{ role: "user", text: item.text }];
      case "answer":
        return [
          {
            role: "assistant",
            text: item.text,
            ...(item.calls.length > 0 && { toolCalls: item.calls.map((call) => varysStep(call)) }),
          },
        ];
      case "result":
        return [{ role: "tool", toolName: item.tool, text: output(item.text, item.failed) }];
      case "note":
        return item.from ? [{ role: "assistant", text: item.text }] : [];
    }
  });
}
