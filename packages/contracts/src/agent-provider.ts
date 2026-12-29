import type { OperationFailed, ProviderFailure } from "./failures.ts";
import type * as Effect from "effect/Effect";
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
  RelatedSession,
  SendTurnInput,
  ResumeTurnInput,
  WatchedSession,
  AgentRun,
  BackgroundWork,
  ForkPoint,
  BrowserView,
  BrowserInput,
  BrowserEvents,
  BrowserViewRequest,
  TalkStart,
  TalkEvent,
} from "./agent-model.ts";
export type * from "./agent-model.ts";
export { RUNTIME_MODES } from "./agent-model.ts";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  ScheduledTaskInput,
  TaskModels,
  TaskRun,
} from "./scheduled.ts";
/** Talking with the agent in a chat: what you say streams to it, what it says streams back. */
export interface TalkSupport<S> {
  start(
    settings: S,
    sessionId: string | undefined,
    emit: (event: TalkEvent) => void,
  ): Effect.Effect<TalkStart, Error>;
  audio(talkId: string, audio: string): Effect.Effect<void, Error>;
  played(talkId: string, mark: string): Effect.Effect<void, Error>;
  end(talkId: string): Effect.Effect<void, Error>;
}

/** The tasks an agent runs on its own schedule (OpenClaw's automations, Hermes's jobs). */
export interface ScheduleSupport<S> {
  /** Null when the agent isn't set up on this device: it isn't listed. */
  list(settings: S): Effect.Effect<Omit<AgentScheduledTasks, "provider"> | null, Error>;
  /** A new task when `id` is null. Its id. */
  save(settings: S, id: string | null, input: ScheduledTaskInput): Effect.Effect<string, Error>;
  setEnabled(settings: S, id: string, enabled: boolean): Effect.Effect<void, Error>;
  runNow(settings: S, id: string): Effect.Effect<void, Error>;
  remove(settings: S, id: string): Effect.Effect<void, Error>;
  runs?(settings: S, id: string, limit: number): Effect.Effect<TaskRun[], Error>;
  runTranscript?(
    settings: S,
    id: string,
    runId: string,
  ): Effect.Effect<ChatSessionMessage[], Error>;
  /** Who results could go to on one of its channels, for its agent `agent`. */
  targets?(settings: S, agent: string, channel: string): Effect.Effect<ChannelTarget[], Error>;
  /** What its agent `agent`'s tasks can run on. */
  models?(settings: S, agent: string): Effect.Effect<TaskModels, Error>;
}

/** One agent's secrets (its key, its pairing), in the platform's: never sent to the renderer, never logged. */
export type AgentSecrets = {
  get(name: string): Effect.Effect<string, Error>;
  set(name: string, value: string): Effect.Effect<void, Error>;
  delete(name: string): Effect.Effect<void, Error>;
};

/** What a kind's `create` is given: the agent it runs. */
export type AgentContext = {
  readonly id: AgentId;
  readonly secrets: AgentSecrets;
  /** Whether the chat a session its agent opened had in Otter was deleted, here or on another device. */
  chatDeleted(sessionId: string): Effect.Effect<boolean, Error>;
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

export interface TurnRefused extends Error {
  readonly _tag: "TurnRefused";
  readonly error: Error & { readonly reported?: string };
}

export type TurnFailure = TurnRefused | ProviderFailure | OperationFailed;

export interface ChatProvider<S extends AgentSettings = AgentSettings> {
  /** What the settings form needs beyond the settings: whether a key is saved, a pairing request. */
  settingsView?(settings: S): Effect.Effect<Record<string, unknown>, Error>;
  checkStatus(settings: S): Effect.Effect<CheckedStatus, Error>;
  sendTurn(input: SendTurnInput, settings: S, emit: Emit): Effect.Effect<void, TurnFailure>;
  /**
   * Picks up a run sent earlier with this request id, which the panel lost
   * (the app quit, the window closed): emits the run so far as a
   * `transcript`, then streams the rest like `sendTurn`. Errors `detached`
   * when the provider can't be reached (try again later), `not_received`
   * when the message never got there. Only providers whose runs outlive
   * the app have it.
   */
  resume?(input: ResumeTurnInput, settings: S, emit: Emit): Effect.Effect<void, TurnFailure>;
  /**
   * Watches these chats' sessions (replacing the last list) for runs no turn
   * started: a completion the agent was woken for, a scheduled job. Each is
   * reported once, and those since a chat's `since` are caught up on.
   */
  watch?(
    settings: S,
    sessions: WatchedSession[],
    started: (run: AgentRun) => void,
    /**
     * A session was read up to `cursor`: the chat keeps it, and is read from there next. `title` is
     * the name of one the agent names itself (its main session), whatever the chat was called.
     */
    read?: (sessionId: string, cursor: string, title?: string) => void,
    /** All that runs in the background of these sessions, each time that changes. */
    background?: (work: BackgroundWork[]) => void,
  ): void;
  /**
   * The agent's gateway says it delivered something to Otter (relay.ts's `AgentPointer`): catch
   * up now, on `sessionKey` too when no chat has it yet. `kind` is passed only for explicit taps.
   */
  delivered?(settings: S, sessionKey?: string, kind?: string): void;
  cancel(requestId: string): void;
  /** Adds a message to the running turn; false when it can't (then queue it). */
  steer(requestId: string, input: string): Effect.Effect<boolean, Error>;
  respondApproval(
    requestId: string,
    approvalId: string,
    decision: ApprovalDecision,
  ): Effect.Effect<void, Error>;
  answerQuestion?(
    requestId: string,
    questionId: string,
    answers: Record<string, string[]> | null,
  ): Effect.Effect<void, Error>;
  listSkills(settings: S): Effect.Effect<Skill[], Error>;
  /** Otter's own sessions, or with `everywhere` every one (others' Slack DMs on a shared agent): see `otherSessions`. */
  listSessions(
    settings: S,
    limit: number,
    everywhere?: boolean,
  ): Effect.Effect<ChatSession[], Error>;
  /** The session that started this one, and the ones it started that you'd open: no helpers of its own. */
  relatedSessions?(settings: S, sessionId: string): Effect.Effect<RelatedSession[], Error>;
  /** Whether `listSessions` leaves out sessions from elsewhere unless asked. */
  readonly otherSessions?: boolean;
  readSession(settings: S, sessionId: string): Effect.Effect<ChatSessionMessage[], Error>;
  readFile?(settings: S, sessionId: string, href: string): Effect.Effect<ChatFile, Error>;
  /**
   * Names the session: `title` as given, or one its model writes from `message`
   * (null when it has none).
   */
  retitle?(
    settings: S,
    sessionId: string,
    name: { title: string } | { message: string },
  ): Effect.Effect<string | null, Error>;
  /** A new session with what came before this message, or all of it: its id. */
  fork?(settings: S, sessionId: string, before?: ForkPoint): Effect.Effect<string, Error>;
  /** Null when the session hasn't browsed, or its browser has closed. */
  browserView?(
    settings: S,
    sessionId: string,
    request: BrowserViewRequest,
  ): Effect.Effect<BrowserView | null, Error>;
  browserInput?(settings: S, input: BrowserInput): Effect.Effect<void, Error>;
  browserEvents?(
    settings: S,
    request: {
      targetId: string;
      profile?: string;
      since?: number;
      run?: string;
      waitMs: number;
    },
  ): Effect.Effect<BrowserEvents, Error>;
  /** The files you chose for the page's own file picker; none cancels it. */
  browserUpload?(
    settings: S,
    upload: { targetId: string; profile?: string; files: { name: string; data: string }[] },
  ): Effect.Effect<void, Error>;
  deleteSession(settings: S, sessionId: string): Effect.Effect<void, Error>;
  readonly schedules?: ScheduleSupport<S>;
  readonly talk?: TalkSupport<S>;
  /** It's being removed from this device: ends what it holds elsewhere (varys's grant), as far as it can. */
  remove?(settings: S): Effect.Effect<void, Error>;
  shutdown(): void;
}

export type CheckedStatus = Pick<
  ProviderSnapshot,
  "installed" | "version" | "status" | "auth" | "message" | "models" | "model" | "sessions" | "talk"
>;

export type ChatFile = { name: string; mimeType: string; data: string; size: number };
