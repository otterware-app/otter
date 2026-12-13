import type { StartedRun as AgentRun } from "@otter/contracts/events";
import { LOCAL_AGENT_KINDS, type ChatTurn } from "@otter/contracts/chats";
import { host } from "@otter/client/host";
import { disabledAgents, openClawAgentId } from "./agent-providers.ts";
import { agentApi, type ApprovalDecision, type AgentId } from "./api.ts";
import type { FollowUpBehavior } from "./chat-queue.ts";
import { track } from "@otter/client/usage";
import {
  type ChatsState,
  type Outgoing,
  type Conversation,
  clampTitle,
  knownAgent,
  get,
  set,
  patchConversation,
  compactingIn,
  setDraft,
  deliveredChatId,
  newConversation,
  captureChatOwner,
} from "./chat-state.ts";
import {
  runStartedAt,
  localRuns,
  dismissAgentNotices,
  DELIVERY_NOTIFIES_MS,
  deliveries,
} from "./run-notices.ts";
import { openChatTab } from "./chat-tabs.ts";
import { loadChat } from "./chat-cache.ts";
import { saveAccepted } from "./chat-saves.ts";

/** Errors sending the message again won't fix: they need Settings, or were asked for. */
export const FINAL = new Set([
  "not_configured",
  "not_installed",
  "provider_disabled",
  "unauthorized",
  "cancelled",
  "pairing_required",
  "origin_not_allowed",
]);

/** What each run in flight was sent, so a failed one can be sent again. */
export const sent = new Map<string, Outgoing>();

export function resetTurns() {
  sent.clear();
  waitingRuns.clear();
}

/**
 * A run picked up after a reload has nothing in `sent`: its message, read back from the chat,
 * unless it carried what only the original send had: attachments, mail context, quotes, a skill.
 */
export function resendable(c: Conversation, requestId: string): Outgoing | null {
  const turn = c.turns.find((t) => t.id === `u-${requestId}`);
  if (
    !turn?.text.trim() ||
    turn.attachments?.length ||
    turn.context ||
    turn.citations?.length ||
    turn.skill
  )
    return null;
  return {
    id: crypto.randomUUID(),
    convoId: c.id,
    provider: c.provider,
    question: turn.text,
    input: turn.text,
    title: clampTitle(turn.text),
  };
}

/** A turn's error when you stopped it: not a failure. */
export const STOPPED = "Stopped.";

export function friendlyError(code: string, provider: AgentId): string {
  const agent = knownAgent(provider);
  const name = agent?.name ?? "The agent";
  switch (code) {
    case "not_configured":
      return `${name} isn't set up. Connect it in Settings → Agents.`;
    case "not_installed":
      return "The Codex CLI wasn't found. Check it in Settings → Agents.";
    case "provider_disabled":
      return `${name} is turned off in Settings → Agents.`;
    case "unauthorized":
      return agent?.kind === "openclaw"
        ? `${name}'s gateway refused this device. Reconnect it in Settings → Agents.`
        : `${name} rejected its API key. Update it in Settings → Agents.`;
    case "unreachable":
      if (agent?.kind === "openclaw") return `Can't reach ${name}'s gateway.`;
      if (agent?.kind === "codex") return `Lost the connection to ${name}.`;
      return `Can't reach ${name}. Are you on Tailscale?`;
    case "timeout":
      return `${name} went quiet for too long, so the run was stopped.`;
    case "cancelled":
      return STOPPED;
    case "pairing_required":
      return "Approve this device on the OpenClaw gateway. The command is in Settings → Agents.";
    case "origin_not_allowed":
      return "The OpenClaw gateway doesn't allow this site yet. See Settings → Agents.";
    case "session_not_found":
      return `This chat's ${name} session no longer exists. Send again to start a new one.`;
    case "not_received":
      return `${name} never got this message. Send it again.`;
    default:
      return /^(agent_error|refused): /.test(code)
        ? code.slice(code.indexOf(": ") + 2)
        : `${name} answered with an error (${code}).`;
  }
}

function forgetRequest(requestId: string) {
  sent.delete(requestId);
  runStartedAt.delete(requestId);
  localRuns.delete(requestId);
  deliveries.delete(requestId);
}

export function forgetConversation(id: string) {
  const run = get().runs[id];
  if (run) {
    void agentApi.cancel(run.provider, run.requestId).catch(() => {});
    forgetRequest(run.requestId);
  }
  for (const entry of waitingRuns.get(id) ?? []) forgetRequest(entry.requestId);
  waitingRuns.delete(id);
  dismissAgentNotices({ chat: id });
}

export function endRun(requestId: string): void {
  const entry = Object.values(get().runs).find((r) => r.requestId === requestId);
  forgetRequest(requestId);
  if (!entry) return;
  set((s) => {
    const runs = { ...s.runs };
    delete runs[entry.convoId];
    return { runs };
  });
  startQueued();
  const waiting = waitingRuns.get(entry.convoId);
  waitingRuns.delete(entry.convoId);
  for (const run of waiting ?? []) void followAgentRun(run);
}

/**
 * A chat's queued message starts once no turn is running in it (after
 * completion, an error, or Stop) — never at a tool boundary; that's what
 * Steer is for. Each chat drains its own queue.
 */
export function startQueued(): void {
  for (;;) {
    const { queue, runs, editingQueued } = get();
    const next = queue.find(
      (m) => !runs[m.convoId] && m.id !== editingQueued?.id && !isHeld(m.convoId),
    );
    if (!next) return;
    set({ queue: queue.filter((m) => m.id !== next.id) });
    startTurn(next);
  }
}

/** Its gateway agent is turned off: what's sent there waits until it's on again. */
function isHeld(convoId: string): boolean {
  const convo = get().conversations.find((c) => c.id === convoId);
  const host = convo && knownAgent(convo.provider);
  const agent = openClawAgentId(convo?.sessionId ?? null);
  return Boolean(host && agent && disabledAgents(host).includes(agent));
}

function appendExchange(
  convoId: string,
  msg: Outgoing,
  requestKey: string,
  intent?: ChatTurn["intent"],
): void {
  const steered = intent === "steer" || intent === "promoted";
  patchConversation(convoId, (c) => ({
    ...c,
    updatedAt: Date.now(),
    returnedAt: Date.now(),
    snoozedUntil: null,
    settledAt: null,
    turns: [
      // A steer joins the run in flight: the reply before it goes on until the run ends.
      ...c.turns.map((t, i) =>
        !steered && i === c.turns.length - 1 && t.role === "assistant" && !t.finishedAt
          ? { ...t, finishedAt: Date.now() }
          : t,
      ),
      {
        id: `u-${requestKey}`,
        role: "user",
        text: msg.question,
        skill: msg.skill?.name,
        context: msg.context,
        attachments: msg.sent,
        citations: msg.citations?.map(({ text, comment }) => ({ text, comment })),
        intent,
        startedAt: Date.now(),
      },
      {
        id: `a-${requestKey}`,
        role: "assistant",
        text: "",
        items: [],
        startedAt: Date.now(),
      },
    ],
  }));
  for (const { title, target } of msg.context?.items ?? []) {
    if (target.kind === "thread")
      openChatTab(convoId, { kind: "thread", accountId: target.accountId, id: target.id }, title, {
        show: false,
      });
  }
}

function startTurn(msg: Outgoing, intent?: ChatTurn["intent"]): void {
  const convo = get().conversations.find((c) => c.id === msg.convoId);
  if (!convo || !get().owner) return;
  const current = captureChatOwner();
  const requestId = crypto.randomUUID();
  const firstTurn = convo.turns.length === 0;
  const agent = firstTurn ? msg.provider : convo.provider;
  sent.set(requestId, msg);
  localRuns.add(requestId);
  runStartedAt.set(requestId, Date.now());
  if (convo.sessionId) void agentApi.noteSent(convo.sessionId).catch(() => {});
  set((s) => ({
    runs: { ...s.runs, [msg.convoId]: { requestId, convoId: msg.convoId, provider: agent } },
    retries: Object.fromEntries(
      Object.entries(s.retries).filter(([, m]) => m.convoId !== msg.convoId),
    ),
  }));
  patchConversation(msg.convoId, (c) => ({
    ...c,
    provider: firstTurn ? agent : c.provider,
    title: firstTurn ? msg.title : c.title,
    device: !firstTurn
      ? c.device
      : LOCAL_AGENT_KINDS.includes(knownAgent(agent)?.kind ?? "")
        ? get().device
        : null,
    openRequest: requestId,
  }));
  appendExchange(msg.convoId, msg, requestId, intent);
  track("agent_turn_started", { agent_kind: knownAgent(agent)?.kind ?? "unknown" });
  agentApi
    .send({
      provider: agent,
      requestId,
      input: msg.input,
      sessionId: convo.sessionId ?? undefined,
      title: firstTurn ? msg.title : undefined,
      skill: msg.skill ? { name: msg.skill.name, path: msg.skill.path } : undefined,
      attachments: msg.attachments,
      previousResponseId: convo.sessionId ? undefined : (convo.lastResponseId ?? undefined),
      chatId: msg.convoId,
    })
    .then(({ ok }) => {
      if (ok && current() && get().runs[msg.convoId]?.requestId === requestId)
        saveAccepted(msg.convoId);
    })
    .catch(() => {
      if (!current() || get().runs[msg.convoId]?.requestId !== requestId) return;
      patchConversation(msg.convoId, (c) => ({
        ...c,
        turns: c.turns.map((t) =>
          t.id === `a-${requestId}`
            ? { ...t, error: friendlyError("unreachable", agent), finishedAt: Date.now() }
            : t,
        ),
        openRequest: null,
      }));
      set((s) => ({ retries: { ...s.retries, [`a-${requestId}`]: msg } }));
      endRun(requestId);
    });
}

function steer(msg: Outgoing, intent: "steer" | "promoted" = "steer"): void {
  const current = captureChatOwner();
  const target = get().runs[msg.convoId];
  if (!target) return startTurn(msg);
  const convo = get().conversations.find((c) => c.id === msg.convoId);
  if (convo?.sessionId) void agentApi.noteSent(convo.sessionId).catch(() => {});
  const key = `${target.requestId}-${msg.id}`;
  appendExchange(msg.convoId, msg, key, intent);
  const refused = () => {
    if (!current() || !get().conversations.some((c) => c.id === msg.convoId)) return;
    patchConversation(msg.convoId, (c) => ({
      ...c,
      turns: c.turns.filter((t) => t.id !== `u-${key}` && t.id !== `a-${key}`),
    }));
    set((s) => ({ queue: [msg, ...s.queue] }));
    startQueued();
  };
  agentApi
    .steer(target.provider, target.requestId, msg.input)
    .then(({ accepted }) => !accepted && refused(), refused);
}

export function sendMessage(msg: Outgoing, followUp: FollowUpBehavior): void {
  const running = Boolean(get().runs[msg.convoId]);
  if (!running && !isHeld(msg.convoId)) return startTurn(msg);
  // As in T3 Code, a message waits in the queue while the run compacts.
  if (!running || followUp === "queue" || msg.attachments || compactingIn(msg.convoId))
    set((s) => ({ queue: [...s.queue, msg] }));
  else steer(msg);
}

/** Sends a failed message again, in place of the failed exchange. */
export function retryTurn(turnId: string): void {
  const msg = get().retries[turnId];
  if (!msg || get().runs[msg.convoId]) return;
  const requestKey = turnId.slice("a-".length);
  patchConversation(msg.convoId, (c) => ({
    ...c,
    turns: c.turns.filter((t) => t.id !== turnId && t.id !== `u-${requestKey}`),
  }));
  startTurn(msg);
}

export function steerQueued(id: string): void {
  const msg = get().queue.find((m) => m.id === id);
  if (!msg || !get().runs[msg.convoId] || compactingIn(msg.convoId)) return;
  if (get().editingQueued?.id === id) cancelQueuedEdit();
  set((s) => ({ queue: s.queue.filter((m) => m.id !== id) }));
  steer(msg, "promoted");
}

export function removeQueued(id: string): void {
  if (get().editingQueued?.id === id) cancelQueuedEdit();
  set((s) => ({ queue: s.queue.filter((m) => m.id !== id) }));
}

export function updateQueued(id: string, text: string): void {
  set((s) => ({
    queue: s.queue.map((m) =>
      m.id === id
        ? {
            ...m,
            question: text,
            input:
              m.input === m.question
                ? text
                : m.question
                  ? m.input.replace(m.question, text)
                  : `${text}\n\n${m.input}`,
            title: clampTitle(text),
          }
        : m,
    ),
  }));
}

/** Moves a queued message into its chat's composer; it stays queued, held, until saved or cancelled. */
export function editQueued(id: string): void {
  const msg = get().queue.find((m) => m.id === id);
  if (!msg) return;
  const { editingQueued, drafts } = get();
  const savedDraft =
    editingQueued?.convoId === msg.convoId ? editingQueued.savedDraft : (drafts[msg.convoId] ?? "");
  set({ editingQueued: { id, convoId: msg.convoId, savedDraft } });
  setDraft(msg.convoId, msg.question);
}

/** Gives the composer its draft back; `convoId` limits it to that chat's edit. */
export function cancelQueuedEdit(convoId?: string): void {
  const editing = get().editingQueued;
  if (!editing || (convoId && editing.convoId !== convoId)) return;
  set({ editingQueued: null });
  setDraft(editing.convoId, editing.savedDraft);
  startQueued();
}

export function stopRun(convoId: string): void {
  const run = get().runs[convoId];
  if (run) void agentApi.cancel(run.provider, run.requestId);
}

export async function respondApproval(
  pending: ChatsState["approvals"][number],
  decision: ApprovalDecision,
): Promise<void> {
  const { approvals, runs } = get();
  if (!approvals.includes(pending)) return;
  const owner = Object.values(runs).find((r) => r.requestId === pending.requestId);
  if (!owner) return;
  const current = captureChatOwner();
  const approvalId = pending.approval.id;
  const { provider, requestId } = owner;
  try {
    await agentApi.respondApproval({ provider, requestId, approvalId, decision });
    if (!current() || !get().approvals.includes(pending)) return;
    track("approval_answered", { decision });
    set((s) => ({ approvals: s.approvals.filter((a) => a !== pending) }));
    dismissAgentNotices({ id: `${provider}:${requestId}:approval:${approvalId}` });
    const session = get().conversations.find((c) => c.id === owner.convoId)?.sessionId;
    if (session) void agentApi.noteResolved(session, `approval:${approvalId}`).catch(() => {});
  } catch (error) {
    if (!current() || !get().approvals.includes(pending)) return;
    host().notice({
      tone: "error",
      title: "Couldn’t send the decision",
      body: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function answerQuestion(
  pending: ChatsState["questions"][number],
  answers: Record<string, string[]> | null,
): Promise<void> {
  const { questions, runs } = get();
  if (!questions.includes(pending)) return;
  const owner = Object.values(runs).find((r) => r.requestId === pending.requestId);
  if (!owner) return;
  const current = captureChatOwner();
  const questionId = pending.question.id;
  try {
    await agentApi.answerQuestion({
      provider: owner.provider,
      requestId: owner.requestId,
      questionId,
      answers,
    });
    if (!current() || !get().questions.includes(pending)) return;
    if (answers) track("question_answered");
    set((s) => ({ questions: s.questions.filter((q) => q !== pending) }));
    dismissAgentNotices({ id: `${owner.provider}:${owner.requestId}:question:${questionId}` });
    const session = get().conversations.find((c) => c.id === owner.convoId)?.sessionId;
    if (session) void agentApi.noteResolved(session, `question:${questionId}`).catch(() => {});
  } catch (error) {
    if (!current() || !get().questions.includes(pending)) return;
    host().notice({
      tone: "error",
      title: "Couldn't send the answer",
      body: error instanceof Error ? error.message : String(error),
    });
  }
}

/** The chat for a session that has none: what an agent delivered to Otter. Every device makes the same one. */
function chatForSession(run: AgentRun, title: string): Conversation {
  const id = deliveredChatId(run.provider, run.sessionId);
  const existing = get().conversations.find((c) => c.id === id);
  if (existing) return existing;
  const convo: Conversation = {
    ...newConversation(run.provider),
    id,
    title: clampTitle(title),
    sessionId: run.sessionId,
  };
  set((s) => ({ conversations: [convo, ...s.conversations] }));
  return convo;
}

/** Runs that started while their chat had a turn going: followed once it ends. */
const waitingRuns = new Map<string, AgentRun[]>();

/** A run the agent started on its own (a completion it was woken for): a turn of its own, without a message. */
export async function followAgentRun(run: AgentRun): Promise<void> {
  const signedIn = captureChatOwner();
  const convo =
    get().conversations.find((c) => c.provider === run.provider && c.sessionId === run.sessionId) ??
    (run.chat ? chatForSession(run, run.chat.title) : undefined);
  if (!convo) return;
  if (run.deliveredAt !== undefined && Date.now() - run.deliveredAt < DELIVERY_NOTIFIES_MS)
    deliveries.set(run.requestId, {
      title: convo.title,
      taskName:
        run.delivery?.kind === "automation" ? (run.delivery.name ?? "Scheduled task") : undefined,
    });
  const wait = () => {
    waitingRuns.set(convo.id, [...(waitingRuns.get(convo.id) ?? []), run]);
  };
  if (get().runs[convo.id]) return wait();
  if (!convo.loaded) await loadChat(convo.id);
  if (!signedIn()) return;
  const turnId = `a-${run.requestId}`;
  const current = get().conversations.find((c) => c.id === convo.id);
  if (!current || current.turns.some((t) => t.id === turnId)) return;
  if (get().runs[convo.id]) return wait();
  // A turn about to be picked up again follows what it led to itself.
  if (current.openRequest) return;
  set((s) => ({
    runs: {
      ...s.runs,
      [convo.id]: { requestId: run.requestId, convoId: convo.id, provider: run.provider },
    },
  }));
  // Something new from the agent (a scheduled task still running, say) brings a settled or snoozed chat back.
  const now = Date.now();
  const away = current.settledAt != null || (current.snoozedUntil ?? 0) > now;
  patchConversation(convo.id, (c) => ({
    ...c,
    ...(away && { settledAt: null, snoozedUntil: null, returnedAt: now, updatedAt: now }),
    turns: [
      ...c.turns,
      {
        id: turnId,
        role: "assistant",
        text: "",
        items: [],
        startedAt: run.deliveredAt ?? now,
        ...(run.delivery && { delivered: run.delivery }),
      },
    ],
    openRequest: run.requestId,
  }));
  const drop = () => {
    if (!signedIn() || get().runs[convo.id]?.requestId !== run.requestId) return;
    patchConversation(convo.id, (c) => ({
      ...c,
      turns: c.turns.filter((t) => t.id !== turnId),
      openRequest: c.openRequest === run.requestId ? null : c.openRequest,
    }));
    endRun(run.requestId);
  };
  try {
    const { resumed } = await agentApi.resume({
      provider: run.provider,
      requestId: run.requestId,
      sessionId: run.sessionId,
      chatId: convo.id,
    });
    if (!resumed) drop();
  } catch {
    drop();
  }
}
