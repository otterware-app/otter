import type {
  BrowserEvents,
  BrowserInput,
  ProviderKind,
  ResumeTurnInput,
  AgentId,
  ProvidersState,
  ApprovalDecision,
  Skill,
  ChatSession,
  RelatedSession,
  ChatSessionMessage,
  ChatAttachment,
  BrowserView,
  AgentSettingsPatch,
  AgentNoticeKind,
  AgentChannel,
} from "@otter/contracts/agent-model";
export type * from "@otter/contracts/agent-model";
import type { AgentOperations } from "@otter/contracts/agent-operations";
import type { Channels } from "@otter/contracts/operations";
import { ipc as invoke } from "@otter/client/bridge";
import { agentClientFor } from "./agent-client.ts";
import { track } from "@otter/client/usage";
import { captureChatOwner } from "./chat-state.ts";
import type { ChatChange } from "@otter/contracts";
import type { AgentAccess, AgentTokens, ConnectedAgent } from "@otter/contracts/agent-tokens";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  ScheduledTaskInput,
  TaskModels,
  TaskRun,
} from "@otter/contracts/scheduled";

export type { ChatChange };

const ipc = agentClientFor<Channels<"agent", AgentOperations>>();

export const agentApi = {
  providers: (): Promise<ProvidersState> => ipc("agent:providers"),

  /** Checks the agents again (one, given its id): their status and the models they offer. */
  refreshProviders: (id?: AgentId): Promise<{ ok: boolean }> =>
    ipc("agent:refreshProviders", id ? { provider: id } : undefined),

  updateSettings: (patch: AgentSettingsPatch): Promise<ProvidersState> =>
    ipc("agent:updateSettings", patch),

  /** Adds an agent of this kind, to set up on its page. */
  add: async (kind: ProviderKind): Promise<{ id: AgentId; state: ProvidersState }> => {
    const added = await ipc("agent:add", { kind });
    track("agent_added", { agent_kind: kind });
    return added;
  },

  remove: async (id: AgentId): Promise<ProvidersState> => {
    const current = captureChatOwner();
    const kind = (await agentApi.providers().catch(() => null))?.providers.find(
      (p) => p.id === id,
    )?.kind;
    if (!current()) throw new Error("The Otter account changed.");
    const state = await ipc("agent:remove", { provider: id });
    if (kind) track("agent_removed", { agent_kind: kind });
    return state;
  },

  /**
   * Starts a turn and returns at once; it streams as `agent:chatEvent`.
   * Without `sessionId` the provider opens a session and reports it in a
   * `session` event; Hermes chats without one chain via `previousResponseId`.
   */
  send: (params: {
    provider: ProviderKind;
    requestId: string;
    input: string;
    sessionId?: string;
    title?: string;
    skill?: { name: string; path?: string };
    attachments?: ChatAttachment[];
    previousResponseId?: string;
    /** The chat the turn is for: pages the agent opens are this chat's. */
    chatId?: string;
  }): Promise<{ ok: boolean }> => ipc("agent:send", params),

  resume: (params: {
    provider: ProviderKind;
    requestId: string;
    sessionId: string;
    resumeFrom?: ResumeTurnInput["resumeFrom"];
    chatId?: string;
  }): Promise<{ resumed: boolean }> => ipc("agent:resume", params),

  /** The agent session this window has on screen while it's in front, or null: its iPhones aren't told of that chat. */
  watching: (params: { window: string; session: string | null }): Promise<{ ok: boolean }> =>
    ipc("agent:watching", params),

  /** Reports whether the user is active in this web tab, so iPhones stay quiet while working here. */
  presence: (params: { window: string; active: boolean }): Promise<{ ok: boolean }> =>
    ipc("agent:presence", params),

  /** Tells the relay this device sent a message in `session`, so replies follow back to it. */
  noteSent: (session: string): Promise<{ ok: boolean }> => ipc("agent:noteSent", { session }),

  /** Tells the relay an approval or question in `session` was answered here, cancelling queued phone escalation. */
  noteResolved: (session: string, id?: string): Promise<{ ok: boolean }> =>
    ipc("agent:noteResolved", { session, id }),

  /** Notifies that an agent is waiting on the user, delivered a message, or finished a run. */
  notifyAsk: (params: {
    provider: ProviderKind;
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
  }): Promise<{ ok: boolean }> => ipc("agent:notifyAsk", params),

  /** Closes stale OS notifications for an ask or chat. */
  dismissNotification: (params: { id?: string; chat?: string }): Promise<{ ok: boolean }> =>
    ipc("agent:dismissNotification", params),

  /** Watches these chats' sessions for runs the agent starts itself; they arrive as `agent:runStarted`. */
  watch: (
    provider: ProviderKind,
    sessions: { id: string; since: number; cursor?: string }[],
  ): Promise<{ ok: boolean }> => ipc("agent:watch", { provider, sessions }),

  /** A push was tapped for a session with no chat here yet: the agents catch up on it, making its chat. */
  delivered: (sessionKey: string, kind?: AgentNoticeKind): Promise<{ ok: boolean }> =>
    ipc("agent:delivered", kind ? { sessionKey, kind } : { sessionKey }),

  stageAttachments: (
    items: { name: string; mime: string; bytes: Uint8Array }[],
  ): Promise<{ attachments: ChatAttachment[]; errors: string[] }> =>
    ipc("agent:stageAttachments", { items }),

  /** The `file:` URL of an attachment this device sent, while it keeps it. */
  stagedAttachmentUri: (id: string, name: string): Promise<{ uri: string | null }> =>
    ipc("agent:stagedAttachmentUri", { id, name }),

  respondApproval: (params: {
    provider: ProviderKind;
    requestId: string;
    approvalId: string;
    decision: ApprovalDecision;
  }): Promise<{ ok: boolean }> => ipc("agent:respondApproval", params),

  answerQuestion: (params: {
    provider: ProviderKind;
    requestId: string;
    questionId: string;
    answers: Record<string, string[]> | null;
  }): Promise<{ ok: boolean }> => ipc("agent:answerQuestion", params),

  steer: (
    provider: ProviderKind,
    requestId: string,
    input: string,
  ): Promise<{ accepted: boolean }> => ipc("agent:steer", { provider, requestId, input }),

  cancel: (provider: ProviderKind, requestId: string): Promise<{ ok: boolean }> =>
    ipc("agent:cancel", { provider, requestId }),

  skills: (provider: ProviderKind): Promise<Skill[]> => ipc("agent:skills", { provider }),

  /** Otter's own sessions, or with `everywhere` every one the agent has (`otherSessions`). */
  sessions: (provider: AgentId, limit = 40, everywhere = false): Promise<ChatSession[]> =>
    ipc("agent:sessions", { provider, limit, everywhere }),

  relatedSessions: (provider: AgentId, sessionId: string): Promise<RelatedSession[] | null> =>
    ipc("agent:relatedSessions", { provider, sessionId }),

  sessionMessages: (provider: ProviderKind, sessionId: string): Promise<ChatSessionMessage[]> =>
    ipc("agent:sessionMessages", { provider, sessionId }),

  readFile: (
    provider: ProviderKind,
    sessionId: string,
    href: string,
  ): Promise<{
    name: string;
    mimeType: string;
    data: string;
    size: number;
  }> => ipc("agent:readFile", { provider, sessionId, href }),

  fork: (
    provider: ProviderKind,
    sessionId: string,
    before?: { requestId?: string; fromEnd: number },
  ): Promise<string> => ipc("agent:fork", { provider, sessionId, before }),

  retitle: (
    provider: ProviderKind,
    sessionId: string,
    name: { title: string } | { message: string },
  ): Promise<string | null> => ipc("agent:retitle", { provider, sessionId, ...name }),

  /** A call in the chat's session (a new one without): its events come as `agent:talkEvent`. */
  talkStart: (
    provider: ProviderKind,
    sessionId: string | null,
  ): Promise<{ talkId: string; sessionId: string; inputRate: number; outputRate: number }> =>
    ipc("agent:talkStart", { provider, sessionId }),

  /** What the microphone heard: mono 16-bit PCM at the call's input rate, base64. */
  talkAudio: (provider: ProviderKind, talkId: string, audio: string): Promise<{ ok: boolean }> =>
    ipc("agent:talkAudio", { provider, talkId, audio }),

  talkPlayed: (provider: ProviderKind, talkId: string, mark: string): Promise<{ ok: boolean }> =>
    ipc("agent:talkPlayed", { provider, talkId, mark }),

  talkEnd: (provider: ProviderKind, talkId: string): Promise<{ ok: boolean }> =>
    ipc("agent:talkEnd", { provider, talkId }),

  browserView: (
    provider: ProviderKind,
    sessionId: string,
    request: { width: number; height: number; except?: string },
  ): Promise<BrowserView | null> => ipc("agent:browserView", { provider, sessionId, ...request }),

  browserInput: (provider: ProviderKind, input: BrowserInput): Promise<{ ok: boolean }> =>
    ipc("agent:browserInput", { provider, ...input }),

  browserEvents: (
    provider: ProviderKind,
    request: { targetId: string; profile?: string; since?: number; run?: string; waitMs: number },
  ): Promise<BrowserEvents | null> => ipc("agent:browserEvents", { provider, ...request }),

  browserUpload: (
    provider: ProviderKind,
    upload: { targetId: string; profile?: string; files: { name: string; data: string }[] },
  ): Promise<{ ok: boolean }> => ipc("agent:browserUpload", { provider, ...upload }),

  deleteSession: (provider: ProviderKind, sessionId: string): Promise<{ ok: boolean }> =>
    ipc("agent:deleteSession", { provider, sessionId }),

  scheduledTasks: (): Promise<AgentScheduledTasks[]> => ipc("agent:scheduled"),
  saveScheduledTask: (
    provider: ProviderKind,
    id: string | null,
    task: ScheduledTaskInput,
  ): Promise<{ id: string }> => {
    if (id === null) track("scheduled_task_created");
    return ipc("agent:saveScheduled", { provider, id, task });
  },
  setScheduledTaskEnabled: (
    provider: ProviderKind,
    id: string,
    enabled: boolean,
  ): Promise<{ ok: boolean }> => ipc("agent:setScheduledEnabled", { provider, id, enabled }),
  runScheduledTask: (provider: ProviderKind, id: string): Promise<{ ok: boolean }> =>
    ipc("agent:runScheduled", { provider, id }),
  deleteScheduledTask: (provider: ProviderKind, id: string): Promise<{ ok: boolean }> =>
    ipc("agent:deleteScheduled", { provider, id }),
  scheduledTaskRuns: (provider: ProviderKind, id: string, limit = 20): Promise<TaskRun[]> =>
    ipc("agent:scheduledRuns", { provider, id, limit }),
  scheduledTargets: (
    provider: ProviderKind,
    agent: string,
    channel: string,
  ): Promise<ChannelTarget[]> => ipc("agent:scheduledTargets", { provider, agent, channel }),
  scheduledModels: (provider: ProviderKind, agent: string): Promise<TaskModels> =>
    ipc("agent:scheduledModels", { provider, agent }),
  scheduledRunTranscript: (
    provider: ProviderKind,
    id: string,
    runId: string,
  ): Promise<ChatSessionMessage[]> => ipc("agent:scheduledRunTranscript", { provider, id, runId }),

  connectedAgents: (): Promise<AgentTokens<ConnectedAgent>> => invoke("mcp:listAgents"),
  addConnectedAgent: (name: string, access: AgentAccess): Promise<string> =>
    invoke("mcp:addAgent", { name, access }),
  setConnectedAgentAccess: (id: string, access: AgentAccess): Promise<void> =>
    invoke("mcp:setAgentAccess", { id, access }),
  removeConnectedAgent: (id: string): Promise<void> => invoke("mcp:removeAgent", { id }),

  channels: (): Promise<{ channels: AgentChannel[]; relayUrl: string }> => ipc("agent:channels"),
  /** Its token is shown only now. */
  makeChannel: (
    label: string,
  ): Promise<{ channel: AgentChannel; token: string; relayUrl: string }> =>
    ipc("agent:makeChannel", { label }),
  deleteChannel: (id: string): Promise<{ ok: boolean }> => ipc("agent:deleteChannel", { id }),
};
