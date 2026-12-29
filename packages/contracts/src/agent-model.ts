import type { ChatDelivery, ChatSender, ChatTurn } from "./chats.ts";
/** What an extension contributes: hermes, openclaw, claude… */
export type ProviderKind = string;
/** One agent the user added, of a kind: what chats, tasks and every call name. */
export type AgentId = string;

export type ProviderState = "ready" | "warning" | "error" | "disabled";

export type ProviderAuth = {
  status: "authenticated" | "unauthenticated" | "unknown";
  label?: string;
  email?: string;
};

export type ProviderOptionChoice = {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
};

export type ProviderModelOption = {
  id: "reasoningEffort" | "serviceTier";
  label: string;
  choices: ProviderOptionChoice[];
};

export type ProviderModel = {
  slug: string;
  name: string;
  /** Upstream provider behind an aggregating agent (Hermes: "Anthropic"). */
  subProvider?: string;
  isDefault?: boolean;
  options?: ProviderModelOption[];
  avatar?: string;
  emoji?: string;
};

export type ProviderSnapshot = {
  id: AgentId;
  kind: ProviderKind;
  /** The name you gave it. */
  name: string;
  /** The picture you gave it (a data URL). */
  avatar: string | null;
  enabled: boolean;
  installed: boolean;
  version: string | null;
  status: ProviderState;
  auth: ProviderAuth;
  /** Epoch ms of the last check; null while the first check runs. */
  checkedAt: number | null;
  message?: string;
  models: ProviderModel[];
  model: string | null;
  sessions: boolean;
  /** Whether a chat can be forked from one of your messages (`ChatProvider.fork`). */
  forks: boolean;
  /** Its chats can be renamed on the agent, and titled again by its model. */
  titles: boolean;
  /** Whether a chat's browser can be watched live (`ChatProvider.browserView`). */
  liveBrowser: boolean;
  /** Whether you can talk with it in a chat now (`ChatProvider.talk`), as its last check found. */
  talk?: boolean;
  /** Its sessions list only Otter's own unless asked for every one (`listSessions`'s `everywhere`). */
  otherSessions: boolean;
  /** The agent's settings, plus what its `settingsView` adds (never its secrets). */
  settings: AgentSettingsView;
};

export type ProvidersState = {
  providers: ProviderSnapshot[];
  /** The agent new chats start with; null when none is added. */
  selected: AgentId | null;
  /** The kinds this device can add. */
  kinds: { kind: ProviderKind; name: string }[];
  /** The account's agents this device can't run (a Mac's Claude): what their chats are named by. */
  others: { id: AgentId; name: string; kind: ProviderKind }[];
};

export type RuntimeMode = "approval-required" | "auto-accept-edits" | "full-access";

export const RUNTIME_MODES: readonly RuntimeMode[] = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
];

export type ApprovalDecision = "once" | "session" | "always" | "deny";

export type ApprovalRequest = {
  id: string;
  kind: "command" | "fileChange" | "permission" | "tool";
  title: string;
  detail?: string;
  reason?: string;
  choices: ApprovalDecision[];
};

export type AgentSettings = {
  enabled: boolean;
  model: string;
  reasoningEffort?: string;
  serviceTier?: string;
  runtimeMode?: RuntimeMode;
};

export type AgentSettingsView = AgentSettings & Record<string, unknown>;

/** `strings`: a list of strings (OpenClaw's gateway agents turned off). */
export type AgentSettingField = "string" | "boolean" | "runtimeMode" | "strings";

export type AgentEntry = {
  id: AgentId;
  kind: ProviderKind;
  name: string;
  avatar?: string;
  settings: AgentSettings;
};

export type ProviderSettings = {
  selected: AgentId | null;
  agents: AgentEntry[];
};

export type ToolStep = {
  kind: "command" | "read" | "edit" | "search" | "web" | "skill" | "tool";
  title: string;
  detail?: string;
  source?: string;
  compaction?: true;
};

export type ChatQuestion = {
  id: string;
  questions: {
    id: string;
    header: string;
    question: string;
    options: { label: string; description?: string }[];
    multiSelect: boolean;
    secret: boolean;
  }[];
  /** Epoch ms when it stops waiting. */
  expiresAt: number;
};

export type ChatEvent =
  | { requestId: string; type: "resumePoint"; resumeFrom: NonNullable<ChatTurn["resumeFrom"]> }
  | { requestId: string; type: "session"; sessionId: string }
  /** A better name for the chat than its first message, from the provider. */
  | { requestId: string; type: "title"; title: string }
  | { requestId: string; type: "delta"; id?: string; text: string }
  /** An authoritative replacement for one assistant message. */
  | { requestId: string; type: "text"; id: string; text: string }
  /** Someone other than you sent the agent something. Said twice, `id` is the same. */
  | { requestId: string; type: "received"; id: string; text: string; sender: ChatSender }
  /** `id` pairs a step with its result. */
  | { requestId: string; type: "tool"; id?: string; step: ToolStep }
  | { requestId: string; type: "toolResult"; id?: string; output: string }
  | { requestId: string; type: "change"; change: import("./index.ts").ChatChange }
  | { requestId: string; type: "approval"; approval: ApprovalRequest }
  | { requestId: string; type: "approvalResolved"; approvalId: string; expired?: boolean }
  | { requestId: string; type: "question"; question: ChatQuestion }
  | { requestId: string; type: "questionResolved"; questionId: string }
  /**
   * What the run has written so far, from the provider's own record: it
   * replaces what the panel shows after the turn's message (a run picked up
   * again after the app quit or lost its connection).
   */
  | { requestId: string; type: "transcript"; messages: ChatSessionMessage[] }
  /** A steer the agent didn't get to before finishing: send it as the next message. */
  | { requestId: string; type: "steerReturned"; text: string }
  /**
   * The run handed off (OpenClaw's yield): the turn stays open, waiting on the subagents it
   * started, each by its label when it has one. Null once it works again.
   */
  | { requestId: string; type: "waiting"; subagents: (string | null)[] | null }
  | { requestId: string; type: "done"; responseId: string | null }
  | { requestId: string; type: "error"; message: string };

export type Emit = (event: ChatEvent) => void;

export type Skill = {
  name: string;
  description: string;
  category: string | null;
  path?: string;
};

export type ChatSession = {
  id: string;
  title: string | null;
  source: string;
  /** Epoch ms. */
  lastActive: number;
  messageCount: number;
  preview: string | null;
};

/** A session that started this one, or that it started, with what it's doing when that's known. */
export type RelatedSession = ChatSession & {
  relation: "parent" | "child";
  state?: "working" | "waiting" | "failed" | "stopped";
};

export type ChatSessionMessage = {
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolName?: string;
  toolCalls?: ToolStep[];
  id?: string;
  /** A `system` message someone else sent the agent: into the run going (`steered`), else it started `run`. */
  sender?: ChatSender;
  steered?: true;
  run?: string;
};

export type ChatAttachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  path: string;
  kind: "image" | "file";
};

export type SendTurnInput = {
  requestId: string;
  input: string;
  sessionId?: string;
  title?: string;
  skill?: { name: string; path?: string };
  attachments?: ChatAttachment[];
  /** Hermes chats without a session: chain via the Responses API. */
  previousResponseId?: string;
};

export type ResumeTurnInput = {
  requestId: string;
  sessionId: string;
  resumeFrom?: ChatTurn["resumeFrom"];
};

/**
 * A chat whose session is watched for runs the agent starts itself; `since` is when its last turn
 * ended, `cursor` where its session was last read up to (the gateway's, for those that have one).
 */
export type WatchedSession = { id: string; since: number; cursor?: string };

/**
 * A run the agent started on its own in a watched session: followed with `resume` under `requestId`.
 * `chat` when the session has no chat yet (what an agent delivered to Otter): start one, so titled.
 */
export type AgentRun = {
  sessionId: string;
  requestId: string;
  chat?: { title: string };
  /** When what an agent delivered was written, so only what's new notifies. */
  deliveredAt?: number;
  /** What it delivered: an automation's result, or a message it sent. */
  delivery?: ChatDelivery;
};

/** What a session's agent left running when its reply ended. */
export type BackgroundWork = {
  sessionId: string;
  /** The agent's turn is held open until they end; else they only run, and may never wake it. */
  waiting: boolean;
  /** Each by the title the agent gave it. The command itself is never here. */
  commands: { id: string; title?: string; startedAt?: number }[];
};

/** One of your messages in a session: the one sent with `requestId`, else the `fromEnd`th from the last (0). */
export type ForkPoint = { requestId?: string; fromEnd: number };

/**
 * A live view of the tab a session's agent browses in: `url` is a WebSocket of JPEG frames
 * (OpenClaw's screencast), null when that tab is still `except`, when `pending` indicates an
 * in-flight host browser call without a target ID yet, or when `unsupported` explains why the
 * session's browser can't be watched live here.
 */
export type BrowserView =
  | {
      targetId: string;
      url: string | null;
      page?: string;
      profile?: string;
      unsupported?: undefined;
      pending?: undefined;
    }
  | {
      targetId?: undefined;
      url: null;
      page?: string;
      profile?: string;
      unsupported: string;
      pending?: undefined;
    }
  | {
      targetId?: undefined;
      url: null;
      page?: string;
      profile?: string;
      unsupported?: undefined;
      pending: true;
    };

/**
 * Your input to the agent's tab, once you've taken control (`take`; false hands it back):
 * mouse, wheel and key events in page CSS px, numbered in the order they were sent.
 */
export type BrowserInput = {
  targetId: string;
  profile?: string;
  take?: boolean;
  seq?: number;
  events?: Record<string, unknown>[];
};

/**
 * What happened on the agent's tab since `since` (absent: just where things are up to), waited
 * for up to `waitMs`: where the pointer went, the field typed in, pop-ups, file pickers, copies.
 */
export type BrowserEvents = {
  /** The plugin's run: its numbers start over with a new one. */
  run: string;
  seq: number;
  dialog: { dialogType: string; message: string; defaultPrompt: string } | null;
  /** Whether a field that takes typing has focus. */
  field?: boolean;
  events: ({ type: string; seq: number } & Record<string, unknown>)[];
};

export type BrowserViewRequest = { width: number; height: number; except?: string };

/** A call started in a chat's session (a new one when it had none): audio is mono 16-bit PCM, base64. */
export type TalkStart = {
  talkId: string;
  sessionId: string;
  inputRate: number;
  outputRate: number;
};

export type TalkEvent =
  | { talkId: string; type: "ready" }
  | { talkId: string; type: "audio"; audio: string }
  /** You spoke over it: what's queued to play stops. */
  | { talkId: string; type: "clear" }
  /** Played once what came before it has: `ChatProvider.talk.played`. */
  | { talkId: string; type: "mark"; name: string }
  | { talkId: string; type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { talkId: string; type: "closed"; error?: string };

/** `{ selected?, [agent id]: its settings, name, avatar }`. */
export type AgentSettingsPatch = { selected?: AgentId } & {
  [id: string]: Record<string, string | boolean | string[]> | string | undefined;
};

export type AgentNoticeKind = "approval" | "question" | "message" | "finished";

export type { AgentChannel } from "./relay.ts";
export type { AgentNotificationsMode } from "./settings.ts";

/** What a kind of agent says of itself to every app, beside what it draws (its extension's `shared/traits.ts`). */
export type AgentTraits = {
  /** Its status while it isn't there to use. */
  missing: { headline: string; detail?: string };
  connectedAs?: boolean;
  /** Its gateway asks before its own tools, by its own rules unless it has full access. */
  serverApprovals?: boolean;
  ownModelSettings?: boolean;
  /** Its models are the agents it runs (an OpenClaw gateway's): the agent picker lists each. */
  subAgents?: boolean;
  /** What the agent reads mail with, named in the line under the mail a message points to; Otter's tools when absent. */
  mailReader?: string;
};
