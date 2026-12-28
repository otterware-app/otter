import type { NotificationAction } from "@otter/contracts/events";
import { useEffect } from "react";
import { listen } from "@otter/client/bridge";
import { followOtterAccount } from "@otter/client/otter-account";
import { useAgentProviders } from "./agent-providers.ts";
import { type ProviderSnapshot } from "./api.ts";
import {
  get,
  clampTitle,
  updateProviders,
  useChats,
  patchConversation,
  ownsEvent,
  captureChatOwner,
  inPlace,
} from "./chat-state.ts";
import {
  respondApproval,
  answerQuestion,
  sendMessage,
  startQueued,
  followAgentRun,
  resetTurns,
} from "./chat-turns.ts";
import { loadChat, followCache, selectChatOwner, startCache } from "./chat-cache.ts";
import { resetSessions, resumeRuns, watchSessions } from "./chat-sessions.ts";
import { resetSpoken } from "./conversations.ts";
import { resetNotices } from "./run-notices.ts";
import { onChatEvent } from "./run-events.ts";

let started = false;

/** Follow sign-ins even when the chat UI is unmounted and a save is still pending. */
export function startChats(): void {
  if (started) return;
  started = true;
  startCache();
  let copy: string | null | undefined = null;
  followOtterAccount(({ user, accountDataId }) => {
    // A web tab may still be talking to a worker from before account copies had ids.
    const id = accountDataId ?? (user ? `legacy:${user.id}` : undefined);
    if (copy === id && get().owner?.userId === user?.id) return;
    copy = id;
    updateProviders([]);
    resetTurns();
    resetSessions();
    resetNotices();
    resetSpoken();
    selectChatOwner(user && id ? { id, userId: user.id, legacy: !accountDataId } : null, id);
  });
}

/** A button or a reply on an agent's notification (macOS), done as the chat's own controls do it. */
async function onNotificationAction(done: NotificationAction): Promise<void> {
  if (!done || !ownsEvent(done)) return;
  const { approvals, questions, runs } = get();
  const keyOf = (requestId: string, ask: string) => {
    const run = Object.values(runs).find((r) => r.requestId === requestId);
    return run && `${run.provider}:${requestId}:${ask}`;
  };
  const approval = approvals.find(
    (a) => keyOf(a.requestId, `approval:${a.approval.id}`) === done.id,
  );
  if (approval) {
    if (done.action === "Approve" || done.action === "Deny")
      await respondApproval(approval, done.action === "Approve" ? "once" : "deny");
    return;
  }
  const question = questions.find(
    (q) => keyOf(q.requestId, `question:${q.question.id}`) === done.id,
  );
  if (question) {
    const answer = done.reply?.trim() || done.action;
    const first = question.question.questions[0];
    if (answer && first) await answerQuestion(question, { [first.id]: [answer] });
    return;
  }
  const text = done.reply?.trim();
  if (!text || !done.chat) return;
  const current = captureChatOwner();
  await loadChat(done.chat);
  if (!current()) return;
  const convo = get().conversations.find((c) => c.id === done.chat);
  if (!convo?.loaded) return;
  sendMessage(
    {
      id: crypto.randomUUID(),
      convoId: convo.id,
      provider: convo.provider,
      question: text,
      input: text,
      title: clampTitle(text),
    },
    "queue",
  );
}

/** The agents as listed now: chats picked up again, and sessions watched for runs of their own. */
export function followAgents(providers: ProviderSnapshot[]): () => void {
  const { owner } = get();
  if (!owner) return () => {};
  updateProviders(providers);
  startQueued();
  resumeRuns(providers);
  if (get().ready) watchSessions(providers);
  return useChats.subscribe((s, prev) => {
    if (s.owner !== owner) return;
    if (s.conversations !== prev.conversations || s.runs !== prev.runs) resumeRuns(providers);
    if (s.ready && s.conversations !== prev.conversations) watchSessions(providers);
  });
}

/** Loads the chats and follows what core says of them and their runs. */
export function followChats(): () => void {
  const offs = [
    listen("agent:chatEvent", (event) => {
      if (event && ownsEvent(event)) onChatEvent(event);
    }),
    listen("notification:action", (raw) => {
      void onNotificationAction(raw);
    }),
    listen("agent:runStarted", (run) => {
      if (run?.provider && run.sessionId && run.requestId && ownsEvent(run))
        void followAgentRun(run);
    }),
    listen("agent:backgroundWork", (said) => {
      if (said && ownsEvent(said))
        useChats.setState((s) => ({ background: { ...s.background, [said.provider]: said.work } }));
    }),
    listen("agent:sessionRead", (read) => {
      if (!read || !ownsEvent(read)) return;
      const current = captureChatOwner();
      const convo = get().conversations.find(
        (c) => c.provider === read.provider && c.sessionId === read.sessionId,
      );
      if (!convo || !read.cursor) return;
      const title = read.title && clampTitle(read.title);
      const moved = convo.cursor !== read.cursor;
      if (!moved && (!title || convo.title === title)) return;
      void loadChat(convo.id).then(() => {
        if (!current()) return;
        patchConversation(convo.id, (c) => ({
          ...c,
          ...(moved && { cursor: read.cursor }),
          ...(title && c.title !== title && { ...inPlace(c), title, updatedAt: Date.now() }),
        }));
      });
    }),
    followCache(),
  ];
  return () => offs.forEach((off) => off());
}

export function useChatEvents(): void {
  const owner = useChats((s) => s.owner);
  const providers = useAgentProviders().data?.providers;
  useEffect(
    () => (providers && owner === get().owner ? followAgents(providers) : undefined),
    [providers, owner],
  );
  useEffect(followChats, []);
}
export {
  type ChatTab,
  type ChatTurn,
  type Conversation,
  type Run,
  type Outgoing,
  type QueuedMessage,
  type ChatsState,
  clampTitle,
  runReplyIds,
  isCompacting,
  isBlank,
  hasDraft,
  isElsewhere,
  useChats,
  setDraft,
  deliveredChatId,
} from "./chat-state.ts";
export {
  searchChatMessages,
  showFoundMessage,
  flushChats,
  retainChat,
  loadChat,
} from "./chat-cache.ts";
export {
  STOPPED,
  sendMessage,
  retryTurn,
  steerQueued,
  removeQueued,
  updateQueued,
  editQueued,
  cancelQueuedEdit,
  stopRun,
  respondApproval,
  answerQuestion,
} from "./chat-turns.ts";
export { showAgentInAppNotice } from "./run-notices.ts";
export {
  isOpenTab,
  openChatTab,
  fileChatPage,
  showChatTab,
  closeChatTab,
  reorderChatTabs,
} from "./chat-tabs.ts";
export {
  setCitations,
  showChat,
  watchChat,
  markChatsSeen,
  markChatUnseen,
  shelveChat,
  pinChat,
  discardDraft,
  renameChat,
  setChatSession,
  hearSpoken,
  endSpoken,
  regenerateTitle,
  newChat,
  deleteConversation,
  forkChat,
  canReconnect,
  reconnectTargets,
  reconnectChat,
  openServerSession,
} from "./conversations.ts";
export { resumeRuns } from "./chat-sessions.ts";
