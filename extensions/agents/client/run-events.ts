import { type ChatTabRef, type ChatTurn, type ChatTurnItem } from "@otter/contracts/chats";
import { agentApi, type ChatEvent } from "./api.ts";
import { mergeChatChanges } from "./chat-changes.ts";
import { placeDelivered } from "./chat-order.ts";
import {
  get,
  patchConversation,
  clampTitle,
  type Outgoing,
  set,
  runReplyIds,
} from "./chat-state.ts";
import {
  notifyAsk,
  dismissAgentNotices,
  notifyFinished,
  isSilentAgentTurn,
  localRuns,
} from "./run-notices.ts";
import { endRun, friendlyError, sent, resendable, FINAL, startQueued } from "./chat-turns.ts";
import { withTranscript } from "./session-transcript.ts";
import { changeTab, linkedFiles, basename, openChatTab, hostOf } from "./chat-tabs.ts";

export function onChatEvent(event: ChatEvent): void {
  if (event?.type === "title") {
    const turnId = `a-${event.requestId}`;
    const convo = get().conversations.find((c) => c.turns.some((t) => t.id === turnId));
    if (convo)
      patchConversation(convo.id, (c) => ({
        ...c,
        title: clampTitle(event.title),
        updatedAt: Date.now(),
      }));
    return;
  }
  const s = event
    ? Object.values(get().runs).find((r) => r.requestId === event.requestId)
    : undefined;
  if (!event || !s) return;
  const opens: {
    result: { ref: ChatTabRef; title: string; made: boolean } | null;
    pages: string[];
    files: { title: string; href: string }[];
    retry: { turnId: string; msg: Outgoing } | null;
  } = { result: null, pages: [], files: [], retry: null };
  if (event.type === "approval") {
    set((st) => ({
      approvals: [
        ...st.approvals.filter(
          (a) => a.requestId !== event.requestId || a.approval.id !== event.approval.id,
        ),
        { requestId: event.requestId, approval: event.approval },
      ],
    }));
    notifyAsk(
      s,
      "approval",
      `approval:${event.approval.id}`,
      event.approval.title,
      event.approval.detail,
    );
    return;
  }
  if (event.type === "approvalResolved") {
    set((st) => ({
      approvals: st.approvals.filter(
        (a) => a.requestId !== event.requestId || a.approval.id !== event.approvalId,
      ),
    }));
    dismissAgentNotices({ id: `${s.provider}:${event.requestId}:approval:${event.approvalId}` });
    const session = get().conversations.find((c) => c.id === s.convoId)?.sessionId;
    if (session)
      void agentApi.noteResolved(session, `approval:${event.approvalId}`).catch(() => {});
    return;
  }
  if (event.type === "question") {
    set((st) => ({
      questions: [
        ...st.questions.filter(
          (q) => q.requestId !== event.requestId || q.question.id !== event.question.id,
        ),
        { requestId: event.requestId, question: event.question },
      ],
    }));
    const [first, ...more] = event.question.questions;
    // As the question card's one-tap answers: a single choice, nothing secret.
    const quick = first && more.length === 0 && !first.multiSelect && !first.secret;
    notifyAsk(
      s,
      "question",
      `question:${event.question.id}`,
      first?.header || "A question for you",
      first?.question,
      quick ? first.options.map((o) => o.label) : undefined,
    );
    return;
  }
  if (event.type === "waiting") {
    set((st) => {
      const run = st.runs[s.convoId];
      if (run?.requestId !== event.requestId) return {};
      return {
        runs: { ...st.runs, [s.convoId]: { ...run, waiting: event.subagents ?? undefined } },
      };
    });
    return;
  }
  if (event.type === "questionResolved") {
    set((st) => ({
      questions: st.questions.filter(
        (q) => q.requestId !== event.requestId || q.question.id !== event.questionId,
      ),
    }));
    dismissAgentNotices({ id: `${s.provider}:${event.requestId}:question:${event.questionId}` });
    const session = get().conversations.find((c) => c.id === s.convoId)?.sessionId;
    if (session)
      void agentApi.noteResolved(session, `question:${event.questionId}`).catch(() => {});
    return;
  }
  if (event.type === "done" || event.type === "error") {
    set((st) => ({
      approvals: st.approvals.filter((a) => a.requestId !== event.requestId),
      questions: st.questions.filter((q) => q.requestId !== event.requestId),
    }));
  }
  if (event.type === "error" && event.message === "detached") {
    endRun(event.requestId);
    return;
  }
  if (event.type === "transcript") {
    // Its turn gone (the chat was replaced under it), it would land on another.
    const turns = get().conversations.find((c) => c.id === s.convoId)?.turns ?? [];
    if (!turns.some((t) => t.id === `a-${event.requestId}` || t.id === `u-${event.requestId}`))
      return;
    patchConversation(s.convoId, (c) => ({
      ...c,
      turns: withTranscript(c.turns, event.requestId, event.messages),
      updatedAt: event.messages.length > 0 ? Date.now() : c.updatedAt,
    }));
    return;
  }
  if (event.type === "done") notifyFinished(s);
  if (event.type === "done" && isSilentAgentTurn(s.convoId, event.requestId)) {
    patchConversation(s.convoId, (c) => ({
      ...c,
      turns: c.turns.filter((t) => t.id !== `a-${event.requestId}`),
      openRequest: c.openRequest === event.requestId ? null : c.openRequest,
    }));
    endRun(event.requestId);
    return;
  }
  if (event.type === "session" && localRuns.has(event.requestId)) {
    void agentApi.noteSent(event.sessionId).catch(() => {});
  }
  patchConversation(s.convoId, (c) => {
    if (event.type === "session") return { ...c, sessionId: event.sessionId, sessionOwned: true };
    const nextTurns = [...c.turns];
    // What's said in a call meanwhile comes after the run's reply, and isn't part of it.
    const at = nextTurns.findLastIndex((t) => !t.spoken);
    const turn = nextTurns[at];
    if (!turn || turn.role !== "assistant") return c;
    const items = [...(turn.items ?? [])];
    const updated: ChatTurn = { ...turn, items };
    const last = items[items.length - 1];
    if (event.type === "change") {
      updated.changes = mergeChatChanges([...(turn.changes ?? []), event.change]);
      opens.result = changeTab(event.change);
    } else if (event.type === "delta" || event.type === "text") {
      // Text continues the text before it; after a step it starts anew.
      const index = event.id
        ? items.findIndex((item) => item.kind === "text" && item.id === event.id)
        : last?.kind === "text"
          ? items.length - 1
          : -1;
      const previous = items[index];
      if (previous?.kind === "text")
        items[index] = {
          ...previous,
          text: event.type === "text" ? event.text : previous.text + event.text,
        };
      else items.push({ kind: "text", id: event.id, text: event.text });
    } else if (event.type === "tool") {
      items.push({ kind: "step", id: event.id, step: event.step });
      const url = event.step.kind === "web" ? event.step.detail?.trim() : undefined;
      if (url && /^https?:\/\//i.test(url)) opens.pages.push(url);
    } else if (event.type === "toolResult") {
      // A step with an id takes its latest result: a fuller one can follow a bare "done".
      const byId = event.id
        ? items.findLastIndex((t) => t.kind === "step" && t.id === event.id)
        : -1;
      const index =
        byId >= 0
          ? byId
          : items.findLastIndex(
              (t) =>
                t.kind === "step" &&
                t.output === undefined &&
                !t.step.compaction &&
                (event.id === undefined || t.id === undefined || t.id === event.id),
            );
      // A step from before a steer finishes in the reply it started in: by its id, or, for an
      // agent without ids (Hermes takes a steer only after its running tools), the step still
      // running there when none runs here.
      const belongs = (item: ChatTurnItem) =>
        item.kind === "step" &&
        (event.id ? item.id === event.id : item.output === undefined && !item.step.compaction);
      const earlier =
        byId < 0 && (event.id || index < 0)
          ? nextTurns.findLastIndex(
              (t) =>
                t !== turn && t.role === "assistant" && !t.finishedAt && t.items?.some(belongs),
            )
          : -1;
      const step = items[index];
      if (earlier >= 0) {
        const before = nextTurns[earlier];
        const at = before.items!.findIndex(belongs);
        nextTurns[earlier] = {
          ...before,
          items: before.items!.map((item, i) =>
            i === at ? { ...item, output: event.output } : item,
          ),
        };
      } else if (step?.kind === "step") items[index] = { ...step, output: event.output };
    } else if (event.type === "error") {
      updated.error = friendlyError(event.message, s.provider);
      const msg = sent.get(event.requestId) ?? resendable(c, event.requestId);
      if (msg && updated.id === `a-${event.requestId}` && !FINAL.has(event.message))
        opens.retry = { turnId: updated.id, msg };
    }
    if (event.type === "done" || event.type === "error") {
      updated.finishedAt = Date.now();
      // A step whose result never came isn't running any more.
      items.forEach((item, i) => {
        if (item.kind === "step" && item.output === undefined) items[i] = { ...item, output: "" };
      });
      const run = runReplyIds(nextTurns);
      nextTurns.forEach((t, i) => {
        if (t === turn || !run.has(t.id) || t.finishedAt) return;
        nextTurns[i] = {
          ...t,
          finishedAt: updated.finishedAt,
          items: t.items?.map((item) =>
            item.kind === "step" && item.output === undefined ? { ...item, output: "" } : item,
          ),
        };
      });
      for (const item of items) {
        if (item.kind === "text") opens.files.push(...linkedFiles(item.text));
        else if (item.step.kind === "edit")
          for (const path of (item.step.detail ?? "").split("\n").filter(Boolean))
            opens.files.push({ title: basename(path), href: path });
      }
    }
    nextTurns[at] = updated;
    if (event.type === "done" && updated.delivered) placeDelivered(nextTurns);
    const lastResponseId =
      event.type === "done" && event.responseId ? event.responseId : c.lastResponseId;
    const sessionId =
      event.type === "error" && event.message === "session_not_found" ? null : c.sessionId;
    const snoozedUntil = event.type === "done" || event.type === "error" ? null : c.snoozedUntil;
    return {
      ...c,
      turns: nextTurns,
      lastResponseId,
      sessionId,
      snoozedUntil,
      updatedAt: Date.now(),
    };
  });
  // What a run made, visited or linked goes in the chat's details, opened only when clicked.
  if (opens.result)
    openChatTab(s.convoId, opens.result.ref, opens.result.title, {
      made: opens.result.made,
      closed: true,
    });
  for (const url of opens.pages)
    openChatTab(s.convoId, { kind: "page", url }, hostOf(url), { closed: true });
  for (const file of opens.files)
    openChatTab(s.convoId, { kind: "file", href: file.href }, file.title, {
      made: true,
      closed: true,
    });
  if (opens.retry) {
    const { turnId, msg } = opens.retry;
    set((st) => ({ retries: { ...st.retries, [turnId]: msg } }));
  }
  if (event.type === "done" || event.type === "error") {
    set((st) => ({
      conversations: st.conversations.map((c) =>
        c.openRequest === event.requestId ? { ...c, openRequest: null } : c,
      ),
      unseen: s.convoId === st.watched ? st.unseen : new Set(st.unseen).add(s.convoId),
    }));
    endRun(event.requestId);
  }
  if (event.type === "steerReturned") {
    set((st) => ({
      queue: [
        {
          id: crypto.randomUUID(),
          convoId: s.convoId,
          provider: s.provider,
          question: event.text,
          input: event.text,
          title: clampTitle(event.text),
        },
        ...st.queue,
      ],
    }));
    startQueued();
  }
}
