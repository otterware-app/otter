import * as Effect from "effect/Effect";

import { setTurnChat } from "../turn-chats.ts";
import * as turns from "../turns.ts";
import { attachmentsOf } from "./attachments.ts";
import {
  validated,
  command,
  everyItem,
  isObject,
  providerOf,
  required,
  sessionIdOf,
  text,
  type AgentHandlers,
} from "./input.ts";

const requestIdOf = (p: { requestId: string }) =>
  required(p?.requestId, "A request id is required.");

function message(input: string) {
  if (!text(input)) throw new Error("Nothing to send.");
  return input;
}

function answersOf(answers: Record<string, string[]> | null) {
  // Only an explicit null skips a question.
  if (answers === null) return null;
  if (
    !isObject(answers) ||
    !Object.values(answers).every((values) => everyItem(values, (v) => typeof v === "string"))
  ) {
    throw new Error("Invalid answers.");
  }
  return answers;
}

export const turnOperations = Effect.gen(function* () {
  const running = yield* turns.makeTurns;
  return {
    send: (p) =>
      command(() => {
        const provider = providerOf(p);
        const requestId = requestIdOf(p);
        const input = p.input;
        if (typeof input !== "string") throw new Error("Invalid message.");
        const skillName = text(p.skill?.name);
        if (p.skill !== undefined && !skillName) throw new Error("Choose a skill.");
        const attachments = attachmentsOf(p.attachments);
        if (!input.trim() && !skillName && !attachments.length) throw new Error("Nothing to send.");
        const chatId = text(p.chatId);
        if (chatId) setTurnChat(requestId, chatId);
        return running.sendTurn(provider, {
          requestId,
          input,
          attachments,
          sessionId: text(p.sessionId) || undefined,
          title: text(p.title) || undefined,
          previousResponseId: text(p.previousResponseId) || undefined,
          skill: skillName
            ? { name: skillName, path: text(p.skill?.path) || undefined }
            : undefined,
        });
      }),
    resume: (p) =>
      validated(() => {
        const provider = providerOf(p);
        const requestId = requestIdOf(p);
        const sessionId = sessionIdOf(p);
        const chatId = text(p.chatId);
        if (chatId) setTurnChat(requestId, chatId);
        return Effect.map(
          running.resumeTurn(provider, {
            requestId,
            sessionId,
            resumeFrom: text(p.resumeFrom?.runId)
              ? {
                  runId: text(p.resumeFrom?.runId),
                  after:
                    typeof p.resumeFrom?.after === "number" && p.resumeFrom.after >= 0
                      ? p.resumeFrom.after
                      : undefined,
                }
              : undefined,
          }),
          (resumed) => ({
            resumed,
          }),
        );
      }),
    respondApproval: (p) =>
      command(() => {
        const decision = p?.decision;
        if (!["once", "session", "always", "deny"].includes(decision))
          throw new Error("Unknown decision.");
        return turns.respondApproval(
          providerOf(p),
          requestIdOf(p),
          required(p.approvalId, "An approval id is required."),
          decision,
        );
      }),
    answerQuestion: (p) =>
      command(() =>
        turns.answerQuestion(
          providerOf(p),
          requestIdOf(p),
          required(p.questionId, "A question id is required."),
          answersOf(p.answers),
        ),
      ),
    steer: (p) =>
      validated(() =>
        Effect.map(
          turns.steerTurn(providerOf(p), requestIdOf(p), message(p.input)),
          (accepted) => ({ accepted }),
        ),
      ),
    cancel: (p) => command(() => turns.cancelTurn(providerOf(p), requestIdOf(p))),
  } satisfies AgentHandlers;
});
