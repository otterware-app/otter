import type {
  ProviderKind,
  AgentId,
  ProvidersState,
  ApprovalDecision,
  Skill,
  ChatSession,
  ChatSessionMessage,
  ChatAttachment,
  SendTurnInput,
  ResumeTurnInput,
  WatchedSession,
  BrowserView,
  BrowserInput,
  BrowserEvents,
  BrowserViewRequest,
  TalkStart,
  AgentSettingsPatch,
  AgentNoticeKind,
} from "./agent-model.ts";
import type { AgentChannel } from "./relay.ts";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  ScheduledTaskInput,
  TaskModels,
  TaskRun,
} from "./scheduled.ts";
import type { ChatListing, ChatSave, ChatMessageMatch, Chat } from "./chats.ts";

type AgentOwner = { owner?: string };
type AgentRef = AgentOwner & { provider: AgentId };
type SessionRef = AgentRef & { sessionId: string };
export type ChatDevice = { id: string; name: string };

/** The local account copy that initiated the operation. Older tabs only support unscoped reads. */
type ChatOwner = { owner: string };

export interface ChatOperations {
  list(params?: ChatOwner): { chats: ChatListing[]; device: ChatDevice };
  get(params: { id: string; owner?: string }): Chat | null;
  search(params: { query: string; owner?: string }): ChatMessageMatch[];
  save(params: ChatSave & ChatOwner & { recovering?: true }): void;
  delete(params: ChatOwner & { id: string }): void;
  adopt(params: ChatOwner & { from: string; into: string }): Chat | null;
}

export interface AgentOperations {
  providers(): ProvidersState;
  refreshProviders(params?: AgentRef): { ok: boolean };
  updateSettings(params: AgentOwner & AgentSettingsPatch): ProvidersState;
  add(params: AgentOwner & { kind: ProviderKind }): { id: AgentId; state: ProvidersState };
  remove(params: AgentRef): ProvidersState;
  send(params: AgentRef & SendTurnInput & { chatId?: string }): { ok: boolean };
  resume(params: AgentRef & ResumeTurnInput & { chatId?: string }): { resumed: boolean };
  watching(params: AgentOwner & { window: string; session: string | null }): { ok: boolean };
  presence(params: AgentOwner & { window: string; active: boolean }): { ok: boolean };
  noteSent(params: AgentOwner & { session: string }): { ok: boolean };
  noteResolved(params: AgentOwner & { session: string; id?: string }): { ok: boolean };
  notifyAsk(
    params: AgentOwner & {
      provider: AgentId;
      key: string;
      kind: AgentNoticeKind;
      title: string;
      body?: string;
      chat?: string;
      /** The chat's session, for a notification to find the chat by when its id changed. */
      session?: string;
      chatTitle?: string;
      taskName?: string;
      options?: string[];
      /** An OpenClaw gateway's agent the chat is with. */
      persona?: string;
      /** The agent's kind's mark (SVG). */
      mark?: string;
      viewing: boolean;
      appFocused: boolean;
    },
  ): { ok: boolean };
  dismissNotification(params: AgentOwner & { id?: string; chat?: string }): { ok: boolean };
  watch(params: AgentRef & { sessions: WatchedSession[] }): { ok: boolean };
  delivered(params: AgentOwner & { sessionKey: string; kind?: AgentNoticeKind }): { ok: boolean };
  stageAttachments(
    params: AgentOwner & { items: { name: string; mime: string; bytes: Uint8Array }[] },
  ): {
    attachments: ChatAttachment[];
    errors: string[];
  };
  stagedAttachmentUri(params: AgentOwner & { id: string; name: string }): { uri: string | null };
  respondApproval(
    params: AgentOwner & {
      provider: AgentId;
      requestId: string;
      approvalId: string;
      decision: ApprovalDecision;
    },
  ): { ok: boolean };
  answerQuestion(
    params: AgentOwner & {
      provider: AgentId;
      requestId: string;
      questionId: string;
      answers: Record<string, string[]> | null;
    },
  ): { ok: boolean };
  steer(params: AgentRef & { requestId: string; input: string }): { accepted: boolean };
  cancel(params: AgentRef & { requestId: string }): { ok: boolean };
  skills(params: AgentRef): Skill[];
  sessions(params: AgentRef & { limit: number; everywhere: boolean }): ChatSession[];
  sessionMessages(params: SessionRef): ChatSessionMessage[];
  readFile(params: SessionRef & { href: string }): {
    name: string;
    mimeType: string;
    data: string;
    size: number;
  };
  fork(params: SessionRef & { before?: { requestId?: string; fromEnd: number } }): string;
  retitle(params: SessionRef & ({ title: string } | { message: string })): string | null;
  talkStart(params: AgentRef & { sessionId: string | null }): TalkStart;
  talkAudio(params: AgentRef & { talkId: string; audio: string }): { ok: boolean };
  talkPlayed(params: AgentRef & { talkId: string; mark: string }): { ok: boolean };
  talkEnd(params: AgentRef & { talkId: string }): { ok: boolean };
  browserView(params: SessionRef & BrowserViewRequest): BrowserView | null;
  browserInput(params: AgentRef & BrowserInput): { ok: boolean };
  browserEvents(
    params: AgentRef & {
      targetId: string;
      profile?: string;
      since?: number;
      run?: string;
      waitMs: number;
    },
  ): BrowserEvents | null;
  browserUpload(
    params: AgentRef & {
      targetId: string;
      profile?: string;
      files: { name: string; data: string }[];
    },
  ): { ok: boolean };
  deleteSession(params: SessionRef): { ok: boolean };
  scheduled(): AgentScheduledTasks[];
  saveScheduled(params: AgentRef & { id: string | null; task: ScheduledTaskInput }): { id: string };
  setScheduledEnabled(params: AgentRef & { id: string; enabled: boolean }): { ok: boolean };
  runScheduled(params: AgentRef & { id: string }): { ok: boolean };
  deleteScheduled(params: AgentRef & { id: string }): { ok: boolean };
  scheduledRuns(params: AgentRef & { id: string; limit: number }): TaskRun[];
  scheduledTargets(params: AgentRef & { agent: string; channel: string }): ChannelTarget[];
  scheduledModels(params: AgentRef & { agent: string }): TaskModels;
  scheduledRunTranscript(params: AgentRef & { id: string; runId: string }): ChatSessionMessage[];
  channels(): { channels: AgentChannel[]; relayUrl: string };
  makeChannel(params: AgentOwner & { label: string }): {
    channel: AgentChannel;
    token: string;
    relayUrl: string;
  };
  deleteChannel(params: AgentOwner & { id: string }): { ok: boolean };
}
