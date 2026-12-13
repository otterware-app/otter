import type {
  ProviderKind,
  AgentId,
  ProviderSnapshot,
  ApprovalDecision,
  AgentSettings,
  AgentSettingField,
  Emit,
  Skill,
  ChatSession,
  ChatSessionMessage,
  SendTurnInput,
  ResumeTurnInput,
  WatchedSession,
  AgentRun,
  ForkPoint,
  BrowserView,
  BrowserInput,
  BrowserEvents,
  BrowserViewRequest,
  TalkStart,
  TalkEvent,
} from "@otter/contracts/agent-model";
export type * from "@otter/contracts/agent-model";
export { RUNTIME_MODES } from "@otter/contracts/agent-model";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  ScheduledTaskInput,
  TaskModels,
  TaskRun,
} from "@otter/contracts/scheduled";
/** Talking with the agent in a chat: what you say streams to it, what it says streams back. */
export interface TalkSupport<S> {
  start(
    settings: S,
    sessionId: string | undefined,
    emit: (event: TalkEvent) => void,
  ): Promise<TalkStart>;
  audio(talkId: string, audio: string): Promise<void>;
  played(talkId: string, mark: string): Promise<void>;
  end(talkId: string): Promise<void>;
}

/** The tasks an agent runs on its own schedule (OpenClaw's automations, Hermes's jobs). */
export interface ScheduleSupport<S> {
  /** Null when the agent isn't set up on this device: it isn't listed. */
  list(settings: S): Promise<Omit<AgentScheduledTasks, "provider"> | null>;
  /** A new task when `id` is null. Its id. */
  save(settings: S, id: string | null, input: ScheduledTaskInput): Promise<string>;
  setEnabled(settings: S, id: string, enabled: boolean): Promise<void>;
  runNow(settings: S, id: string): Promise<void>;
  remove(settings: S, id: string): Promise<void>;
  runs?(settings: S, id: string, limit: number): Promise<TaskRun[]>;
  runTranscript?(settings: S, id: string, runId: string): Promise<ChatSessionMessage[]>;
  /** Who results could go to on one of its channels, for its agent `agent`. */
  targets?(settings: S, agent: string, channel: string): Promise<ChannelTarget[]>;
  /** What its agent `agent`'s tasks can run on. */
  models?(settings: S, agent: string): Promise<TaskModels>;
}

/** One agent's secrets (its key, its pairing), in the platform's: never sent to the renderer, never logged. */
export type AgentSecrets = {
  get(name: string): Promise<string>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
};

/** What a kind's `create` is given: the agent it runs. */
export type AgentContext = {
  readonly id: AgentId;
  readonly secrets: AgentSecrets;
  /** Checks its status again, as when its connection is back after a check that failed. */
  recheck(): void;
};

/**
 * A kind of agent, from its extension: the user adds any number of them, each its own
 * `ChatProvider` from `create`, with its own connections and runs.
 */
export interface AgentType<S extends AgentSettings = AgentSettings> {
  readonly kind: ProviderKind;
  readonly displayName: string;
  readonly defaults: S;
  readonly fields: { [K in keyof S]?: AgentSettingField };
  /** Settings that are each device's own (where a CLI lives): the others follow the account. */
  readonly deviceFields?: readonly (keyof S)[];
  readonly restartFields?: readonly (keyof S)[];
  readonly strictModels?: boolean;
  /** The secrets it keeps in `AgentContext.secrets`: forgotten when it's removed. */
  readonly secrets?: readonly string[];
  /** Those of them that pair this device alone (OpenClaw's device key): the others follow the account. */
  readonly deviceSecrets?: readonly string[];
  create(agent: AgentContext): ChatProvider<S>;
}

export interface ChatProvider<S extends AgentSettings = AgentSettings> {
  /** What the settings form needs beyond the settings: whether a key is saved, a pairing request. */
  settingsView?(settings: S): Promise<Record<string, unknown>>;
  checkStatus(settings: S): Promise<CheckedStatus>;
  sendTurn(input: SendTurnInput, settings: S, emit: Emit): Promise<void>;
  /**
   * Picks up a run sent earlier with this request id, which the panel lost
   * (the app quit, the window closed): emits the run so far as a
   * `transcript`, then streams the rest like `sendTurn`. Errors `detached`
   * when the provider can't be reached (try again later), `not_received`
   * when the message never got there. Only providers whose runs outlive
   * the app have it.
   */
  resume?(input: ResumeTurnInput, settings: S, emit: Emit): Promise<void>;
  /**
   * Watches these chats' sessions (replacing the last list) for runs no turn
   * started: a completion the agent was woken for, a scheduled job. Each is
   * reported once, and those since a chat's `since` are caught up on.
   */
  watch?(
    settings: S,
    sessions: WatchedSession[],
    started: (run: AgentRun) => void,
    /** A session was read up to `cursor`: the chat keeps it, and is read from there next. */
    read?: (sessionId: string, cursor: string) => void,
  ): void;
  /**
   * The agent's gateway says it delivered something to Otter (relay.ts's `AgentPointer`): catch
   * up now, on `sessionKey` too when no chat has it yet. `kind` is passed only for explicit taps.
   */
  delivered?(settings: S, sessionKey?: string, kind?: string): void;
  cancel(requestId: string): void;
  /** Adds a message to the running turn; false when it can't (then queue it). */
  steer(requestId: string, input: string): Promise<boolean>;
  respondApproval(requestId: string, approvalId: string, decision: ApprovalDecision): Promise<void>;
  answerQuestion?(
    requestId: string,
    questionId: string,
    answers: Record<string, string[]> | null,
  ): Promise<void>;
  listSkills(settings: S): Promise<Skill[]>;
  /** Otter's own sessions, or with `everywhere` every one (others' Slack DMs on a shared agent): see `otherSessions`. */
  listSessions(settings: S, limit: number, everywhere?: boolean): Promise<ChatSession[]>;
  /** Whether `listSessions` leaves out sessions from elsewhere unless asked. */
  readonly otherSessions?: boolean;
  readSession(settings: S, sessionId: string): Promise<ChatSessionMessage[]>;
  readFile?(settings: S, sessionId: string, href: string): Promise<ChatFile>;
  /**
   * Names the session: `title` as given, or one its model writes from `message`
   * (null when it has none).
   */
  retitle?(
    settings: S,
    sessionId: string,
    name: { title: string } | { message: string },
  ): Promise<string | null>;
  /** A new session with what came before this message, or all of it: its id. */
  fork?(settings: S, sessionId: string, before?: ForkPoint): Promise<string>;
  /** Null when the session hasn't browsed, or its browser has closed. */
  browserView?(
    settings: S,
    sessionId: string,
    request: BrowserViewRequest,
  ): Promise<BrowserView | null>;
  browserInput?(settings: S, input: BrowserInput): Promise<void>;
  browserEvents?(
    settings: S,
    request: {
      targetId: string;
      profile?: string;
      since?: number;
      run?: string;
      waitMs: number;
    },
  ): Promise<BrowserEvents>;
  /** The files you chose for the page's own file picker; none cancels it. */
  browserUpload?(
    settings: S,
    upload: { targetId: string; profile?: string; files: { name: string; data: string }[] },
  ): Promise<void>;
  deleteSession(settings: S, sessionId: string): Promise<void>;
  readonly schedules?: ScheduleSupport<S>;
  readonly talk?: TalkSupport<S>;
  /** It's being removed from this device: ends what it holds elsewhere (varys's grant), as far as it can. */
  remove?(settings: S): Promise<void>;
  shutdown(): void;
}

export type CheckedStatus = Pick<
  ProviderSnapshot,
  "installed" | "version" | "status" | "auth" | "message" | "models" | "model" | "sessions" | "talk"
>;

export type ChatFile = { name: string; mimeType: string; data: string; size: number };
