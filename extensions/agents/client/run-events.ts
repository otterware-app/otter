import { host } from "@otter/client/host";
import { agentApi, type ChatEvent } from "./api.ts";
import { mergeChatChanges } from "./chat-changes.ts";
import { placeDelivered } from "./chat-order.ts";
import { isQuiet } from "./chat-shelves.ts";
import {
  get,
  patchConversation,
  clampTitle,
  type Conversation,
  type Run,
  set,
} from "./chat-state.ts";
import {
  notifyAsk,
  forgetAsk,
  notifyFinished,
  isSilentAgentTurn,
  localRuns,
} from "./run-notices.ts";
import { endRun, friendlyError, sent, resendable, FINAL, startQueued } from "./chat-turns.ts";
import { withTranscript } from "./session-transcript.ts";
import { changeTab, openChatTab, hostOf } from "./chat-tabs.ts";
import {
  filesMentioned,
  openReply,
  type OpenReply,
  withReceived,
  withReply,
  withRunFinished,
  withStepResult,
  writeText,
} from "./run-reply.ts";

type EventOf<Type extends ChatEvent["type"]> = Extract<ChatEvent, { type: Type }>;
type RunEventType = Exclude<ChatEvent["type"], "title">;

const onRunEvent: { [Type in RunEventType]: (run: Run, event: EventOf<Type>) => void } = {
  session: linkSession,
  resumePoint: (run, { resumeFrom }) =>
    patchConversation(run.convoId, (c) => ({
      ...c,
      turns: c.turns.map((t) => (t.id === `u-${run.requestId}` ? { ...t, resumeFrom } : t)),
    })),
  delta: (run, { id, text }) => writeReplyText(run, { id, text, replaces: false }),
  text: (run, { id, text }) => writeReplyText(run, { id, text, replaces: true }),
  received: takeReceived,
  tool: startStep,
  toolResult: finishStep,
  change: recordChange,
  approval: askApproval,
  approvalResolved: resolveApproval,
  question: askQuestion,
  questionResolved: resolveQuestion,
  transcript: takeTranscript,
  steerReturned: queueReturnedSteer,
  waiting: markWaiting,
  done: completeRun,
  error: failRun,
};

export function onChatEvent(event: ChatEvent): void {
  if (!event) return;
  if (event.type === "title") return renameByTurn(event);
  const run = Object.values(get().runs).find((r) => r.requestId === event.requestId);
  if (!run) return;
  const handle = onRunEvent[event.type] as (run: Run, event: ChatEvent) => void;
  handle(run, event);
}

const conversationOf = (run: Run) => get().conversations.find((c) => c.id === run.convoId);

function renameByTurn({ requestId, title }: EventOf<"title">) {
  const turnId = `a-${requestId}`;
  const convo = get().conversations.find((c) => c.turns.some((t) => t.id === turnId));
  if (!convo) return;
  patchConversation(convo.id, (c) => ({
    ...c,
    title: clampTitle(title),
    updatedAt: Date.now(),
  }));
}

function linkSession(run: Run, { sessionId }: EventOf<"session">) {
  if (localRuns.has(run.requestId)) void agentApi.noteSent(sessionId).catch(() => {});
  patchConversation(run.convoId, (c) => ({ ...c, sessionId, sessionOwned: true }));
}

function editReply(
  run: Run,
  edit: (open: OpenReply, convo: Conversation) => Partial<Conversation>,
): OpenReply | null {
  const open = openReply(conversationOf(run)?.turns ?? []);
  if (!open) return null;
  patchConversation(run.convoId, (c) => ({ ...c, ...edit(open, c), updatedAt: Date.now() }));
  return open;
}

function writeReplyText(run: Run, write: Parameters<typeof writeText>[1]) {
  editReply(run, (open) => ({
    turns: withReply(open, { items: writeText(open.reply.items, write) }),
  }));
}

function takeReceived(run: Run, { id, text, sender }: EventOf<"received">) {
  editReply(run, (open) => ({
    turns: withReply(open, {
      items: withReceived(open.reply.items, { kind: "text", id, text, sender }),
    }),
  }));
}

function startStep(run: Run, { id, step }: EventOf<"tool">) {
  const started = editReply(run, (open) => ({
    turns: withReply(open, { items: [...open.reply.items, { kind: "step", id, step }] }),
  }));
  const page = step.kind === "web" ? step.detail?.trim() : undefined;
  if (started && page && /^https?:\/\//i.test(page))
    openChatTab(run.convoId, { kind: "page", url: page }, hostOf(page), { closed: true });
}

function finishStep(run: Run, { id, output }: EventOf<"toolResult">) {
  editReply(run, (open) => ({ turns: withStepResult(open, id, output) }));
}

function recordChange(run: Run, { change }: EventOf<"change">) {
  const recorded = editReply(run, (open) => ({
    turns: withReply(open, {
      changes: mergeChatChanges([...(open.reply.changes ?? []), change]),
    }),
  }));
  const tab = changeTab(change);
  if (recorded && tab)
    openChatTab(run.convoId, tab.ref, tab.title, { made: tab.made, closed: true });
}

function askApproval(run: Run, { requestId, approval }: EventOf<"approval">) {
  set((s) => ({
    approvals: [
      ...s.approvals.filter((a) => a.requestId !== requestId || a.approval.id !== approval.id),
      { requestId, approval },
    ],
  }));
  notifyAsk(run, "approval", `approval:${approval.id}`, approval.title, approval.detail);
}

function resolveApproval(
  run: Run,
  { requestId, approvalId, expired }: EventOf<"approvalResolved">,
) {
  if (expired) host().notice({ tone: "error", title: "This approval is no longer pending" });
  set((s) => ({
    approvals: s.approvals.filter((a) => a.requestId !== requestId || a.approval.id !== approvalId),
  }));
  forgetAsk(run, `approval:${approvalId}`);
}

function askQuestion(run: Run, { requestId, question }: EventOf<"question">) {
  set((s) => ({
    questions: [
      ...s.questions.filter((q) => q.requestId !== requestId || q.question.id !== question.id),
      { requestId, question },
    ],
  }));
  const [first, ...more] = question.questions;
  const answerableInOneTap = first && more.length === 0 && !first.multiSelect && !first.secret;
  notifyAsk(
    run,
    "question",
    `question:${question.id}`,
    first?.header || "A question for you",
    first?.question,
    answerableInOneTap ? first.options.map((o) => o.label) : undefined,
  );
}

function resolveQuestion(run: Run, { requestId, questionId }: EventOf<"questionResolved">) {
  set((s) => ({
    questions: s.questions.filter((q) => q.requestId !== requestId || q.question.id !== questionId),
  }));
  forgetAsk(run, `question:${questionId}`);
}

function markWaiting({ convoId }: Run, { requestId, subagents }: EventOf<"waiting">) {
  set((s) => {
    const run = s.runs[convoId];
    if (run?.requestId !== requestId) return {};
    return { runs: { ...s.runs, [convoId]: { ...run, waiting: subagents ?? undefined } } };
  });
}

function takeTranscript(run: Run, { requestId, messages }: EventOf<"transcript">) {
  const turns = conversationOf(run)?.turns ?? [];
  const stillHasRun = turns.some((t) => t.id === `a-${requestId}` || t.id === `u-${requestId}`);
  if (!stillHasRun) return;
  patchConversation(run.convoId, (c) => ({
    ...c,
    turns: withTranscript(c.turns, requestId, messages),
    updatedAt: messages.length > 0 ? Date.now() : c.updatedAt,
  }));
}

function touchChat(run: Run) {
  editReply(run, () => ({}));
}

function queueReturnedSteer(run: Run, { text }: EventOf<"steerReturned">) {
  const { convoId, provider } = run;
  touchChat(run);
  set((s) => ({
    queue: [
      {
        id: crypto.randomUUID(),
        convoId,
        provider,
        question: text,
        input: text,
        title: clampTitle(text),
      },
      ...s.queue,
    ],
  }));
  startQueued();
}

function completeRun(run: Run, { responseId }: EventOf<"done">) {
  clearAsks(run);
  notifyFinished(run);
  if (isSilentAgentTurn(run.convoId, run.requestId)) return dropReply(run);
  finishReply(run, (open, c) => {
    const turns = withRunFinished(open);
    if (open.reply.delivered) placeDelivered(turns);
    return { turns, lastResponseId: responseId || c.lastResponseId };
  });
  closeRun(run);
}

function failRun(run: Run, { message }: EventOf<"error">) {
  clearAsks(run);
  if (message === "detached") return endRun(run.requestId);
  finishReply(run, (open, c) => ({
    turns: withRunFinished(open, friendlyError(message, run.provider)),
    sessionId: message === "session_not_found" ? null : c.sessionId,
  }));
  if (!FINAL.has(message)) offerRetry(run);
  closeRun(run);
}

function clearAsks({ requestId }: Run) {
  set((s) => ({
    approvals: s.approvals.filter((a) => a.requestId !== requestId),
    questions: s.questions.filter((q) => q.requestId !== requestId),
  }));
}

function dropReply({ convoId, requestId }: Run) {
  patchConversation(convoId, (c) => ({
    ...c,
    turns: c.turns.filter((t) => t.id !== `a-${requestId}`),
    openRequest: c.openRequest === requestId ? null : c.openRequest,
  }));
  endRun(requestId);
}

function finishReply(run: Run, finish: Parameters<typeof editReply>[1]) {
  const open = editReply(run, (reply, c) => ({
    ...finish(reply, c),
    ...(!isQuiet(reply.reply) && { snoozedUntil: null }),
  }));
  for (const { href, title } of filesMentioned(open?.reply.items ?? []))
    openChatTab(run.convoId, { kind: "file", href }, title, { made: true, closed: true });
}

function offerRetry(run: Run) {
  const convo = conversationOf(run);
  const turnId = `a-${run.requestId}`;
  if (!convo || openReply(convo.turns)?.reply.id !== turnId) return;
  const msg = sent.get(run.requestId) ?? resendable(convo, run.requestId);
  if (msg) set((s) => ({ retries: { ...s.retries, [turnId]: msg } }));
}

function closeRun({ convoId, requestId }: Run) {
  const turn = get()
    .conversations.find((c) => c.id === convoId)
    ?.turns.find((t) => t.id === `a-${requestId}`);
  set((s) => ({
    conversations: s.conversations.map((c) =>
      c.openRequest === requestId ? { ...c, openRequest: null } : c,
    ),
    unseen:
      convoId === s.watched || (turn && isQuiet(turn)) ? s.unseen : new Set(s.unseen).add(convoId),
  }));
  endRun(requestId);
}
