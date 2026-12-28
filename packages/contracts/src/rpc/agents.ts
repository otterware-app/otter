import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { RequestFailure } from "../failures.ts";

const providerAuth = S.Struct({
  status: S.Literals(["authenticated", "unauthenticated", "unknown"]),
  label: S.optional(S.String),
  email: S.optional(S.String),
});
const providerOptionChoice = S.Struct({
  id: S.String,
  label: S.String,
  description: S.optional(S.String),
  isDefault: S.optional(S.Boolean),
});
const providerModelOption = S.Struct({
  id: S.Literals(["reasoningEffort", "serviceTier"]),
  label: S.String,
  choices: array(providerOptionChoice),
});
const providerModel = S.Struct({
  slug: S.String,
  name: S.String,
  subProvider: S.optional(S.String),
  isDefault: S.optional(S.Boolean),
  options: S.optional(array(providerModelOption)),
  avatar: S.optional(S.String),
  emoji: S.optional(S.String),
});
const agentSettingsView = S.StructWithRest(
  S.Struct({
    enabled: S.Boolean,
    model: S.String,
    reasoningEffort: S.optional(S.String),
    serviceTier: S.optional(S.String),
    runtimeMode: S.optional(S.Literals(["approval-required", "auto-accept-edits", "full-access"])),
  }),
  [S.Record(S.String, S.Unknown)],
);
export const providerSnapshot = S.Struct({
  id: S.String,
  kind: S.String,
  name: S.String,
  avatar: S.NullOr(S.String),
  enabled: S.Boolean,
  installed: S.Boolean,
  version: S.NullOr(S.String),
  status: S.Literals(["error", "ready", "warning", "disabled"]),
  auth: providerAuth,
  checkedAt: S.NullOr(S.Finite),
  message: S.optional(S.String),
  models: array(providerModel),
  model: S.NullOr(S.String),
  sessions: S.Boolean,
  forks: S.Boolean,
  titles: S.Boolean,
  liveBrowser: S.Boolean,
  talk: S.optional(S.Boolean),
  otherSessions: S.Boolean,
  settings: agentSettingsView,
});
export const providersState = S.Struct({
  providers: array(providerSnapshot),
  selected: S.NullOr(S.String),
  kinds: array(S.Struct({ kind: S.String, name: S.String })),
  others: array(S.Struct({ id: S.String, name: S.String, kind: S.String })),
});
const agentRef = S.Struct({ owner: S.optional(S.String), provider: S.String });
const chatAttachment = S.Struct({
  id: S.String,
  name: S.String,
  mime: S.String,
  size: S.Finite,
  path: S.String,
  kind: S.Literals(["image", "file"]),
});
export const agentNoticeKind = S.Literals(["message", "approval", "question", "finished"]);
const watchedSession = S.Struct({ id: S.String, since: S.Finite, cursor: S.optional(S.String) });
export const approvalDecision = S.Literals(["once", "session", "always", "deny"]);
const skill = S.Struct({
  name: S.String,
  description: S.String,
  category: S.NullOr(S.String),
  path: S.optional(S.String),
});
const chatSession = S.Struct({
  id: S.String,
  title: S.NullOr(S.String),
  source: S.String,
  lastActive: S.Finite,
  messageCount: S.Finite,
  preview: S.NullOr(S.String),
});
const relatedSession = S.Struct({
  ...chatSession.fields,
  relation: S.Literals(["parent", "child"]),
  state: S.optional(S.Literals(["working", "waiting", "failed", "stopped"])),
});
const sessionRef = S.Struct({
  owner: S.optional(S.String),
  provider: S.String,
  sessionId: S.String,
});
export const toolStep = S.Struct({
  kind: S.Literals(["search", "web", "tool", "command", "read", "edit", "skill"]),
  title: S.String,
  detail: S.optional(S.String),
  source: S.optional(S.String),
  compaction: S.optional(S.Literal(true)),
});
export const chatSender = S.Struct({
  name: S.optional(S.String),
  sessionId: S.optional(S.String),
  scheduled: S.optional(S.Literal(true)),
});
export const chatSessionMessage = S.Struct({
  role: S.Literals(["user", "system", "assistant", "tool"]),
  text: S.String,
  toolName: S.optional(S.String),
  toolCalls: S.optional(array(toolStep)),
  id: S.optional(S.String),
  sender: S.optional(chatSender),
  steered: S.optional(S.Literal(true)),
  run: S.optional(S.String),
});
const talkStart = S.Struct({
  talkId: S.String,
  sessionId: S.String,
  inputRate: S.Finite,
  outputRate: S.Finite,
});
const browserEvents = S.Struct({
  run: S.String,
  seq: S.Finite,
  dialog: S.NullOr(S.Struct({ dialogType: S.String, message: S.String, defaultPrompt: S.String })),
  field: S.optional(S.Boolean),
  events: array(
    S.StructWithRest(S.Struct({ type: S.String, seq: S.Finite }), [S.Record(S.String, S.Unknown)]),
  ),
});
const scheduleOptions = [
  S.Struct({ kind: S.Literal("cron"), expr: S.String, tz: S.optional(S.String) }),
  S.Struct({ kind: S.Literal("every"), everyMs: S.Finite }),
  S.Struct({ kind: S.Literal("at"), at: S.String }),
] as const;
const taskSchedule = S.Union([
  ...scheduleOptions,
  S.Struct({ kind: S.Literal("other"), text: S.String }),
]);
const taskDelivery = S.Union([
  S.Struct({ kind: S.Literal("none") }),
  S.Struct({ kind: S.Literal("otter"), chat: S.Literals(["new", "one"]) }),
  S.Struct({
    kind: S.Literal("channel"),
    channel: S.String,
    label: S.String,
    to: S.optional(S.String),
    accountId: S.optional(S.String),
    threadId: S.optional(S.String),
  }),
  S.Struct({ kind: S.Literal("webhook"), url: S.String }),
  S.Struct({ kind: S.Literal("elsewhere"), label: S.String }),
]);
const scheduledTask = S.Struct({
  provider: S.String,
  id: S.String,
  agent: S.optional(S.String),
  name: S.String,
  description: S.optional(S.String),
  prompt: S.optional(S.String),
  runs: S.optional(S.String),
  schedule: taskSchedule,
  conditional: S.optional(S.Literal(true)),
  enabled: S.Boolean,
  running: S.Boolean,
  nextRunAt: S.optional(S.Finite),
  lastRun: S.optional(
    S.Struct({
      at: S.Finite,
      status: S.Literals(["error", "ok", "skipped"]),
      error: S.optional(S.String),
      durationMs: S.optional(S.Finite),
    }),
  ),
  delivery: taskDelivery,
  deliveryProblem: S.optional(S.String),
  failureAlerts: S.optional(S.String),
  managedBy: S.optional(S.String),
  autoPaused: S.optional(S.String),
  revision: S.optional(S.String),
  undeliverable: S.optional(S.Literal(true)),
  model: S.optional(S.String),
  chats: S.optional(array(S.String)),
});
const deliveryChannel = S.Struct({
  id: S.String,
  label: S.String,
  accounts: array(S.String),
  defaultAccount: S.optional(S.String),
});
const agentScheduledTasks = S.Struct({
  provider: S.String,
  tasks: array(scheduledTask),
  error: S.optional(S.String),
  readOnly: S.optional(S.String),
  channels: array(deliveryChannel),
  can: S.Struct({
    create: S.Boolean,
    deliverToOtter: S.Boolean,
    webhooks: S.Boolean,
    history: S.Boolean,
    timeZones: S.Boolean,
  }),
});
const scheduledTaskInput = S.Struct({
  name: S.String,
  prompt: S.optional(S.String),
  schedule: S.Union(scheduleOptions),
  agent: S.optional(S.String),
  resultsTo: S.optional(
    S.Union([
      S.Struct({ kind: S.Literal("new-chat") }),
      S.Struct({ kind: S.Literal("off") }),
      S.Struct({
        kind: S.Literal("channel"),
        channel: S.String,
        to: S.String,
        accountId: S.optional(S.String),
      }),
      S.Struct({ kind: S.Literal("webhook"), url: S.String }),
    ]),
  ),
  model: S.optional(S.NullOr(S.String)),
  revision: S.optional(S.String),
});
const taskRun = S.Struct({
  id: S.String,
  at: S.Finite,
  status: S.Literals(["error", "ok", "skipped"]),
  durationMs: S.optional(S.Finite),
  error: S.optional(S.String),
  summary: S.optional(S.String),
  model: S.optional(S.String),
  delivered: S.optional(S.Boolean),
  silent: S.optional(S.Literal(true)),
  sentTo: S.optional(S.Struct({ channel: S.String, to: S.optional(S.String) })),
  deliveryError: S.optional(S.String),
});
const channelTarget = S.Struct({
  target: S.String,
  label: S.optional(S.String),
  accountId: S.optional(S.String),
});
const taskModels = S.Struct({
  agentModel: S.optional(S.String),
  models: array(S.Struct({ id: S.String, name: S.String })),
});
const agentChannel = S.Struct({
  id: S.String,
  label: S.String,
  createdAt: S.Finite,
  lastUsedAt: S.NullOr(S.Finite),
});
const chatTabRef = S.Union([
  S.Struct({ kind: S.Literal("thread"), accountId: S.String, id: S.String }),
  S.Struct({ kind: S.Literal("draft"), accountId: S.String, id: S.String }),
  S.Struct({ kind: S.Literal("page"), url: S.String }),
  S.Struct({ kind: S.Literal("file"), href: S.String }),
]);
const chatTab = S.Struct({
  id: S.String,
  title: S.String,
  ref: chatTabRef,
  addedAt: S.Finite,
  made: S.optional(S.Boolean),
  closedAt: S.optional(S.NullOr(S.Finite)),
});
export const chatMetadata = S.Struct({
  id: S.String,
  createdAt: S.Finite,
  cursor: S.optional(S.NullOr(S.String)),
  tabs: array(chatTab),
  title: S.String,
  updatedAt: S.Finite,
  provider: S.String,
  device: S.NullOr(S.Struct({ id: S.String, name: S.String })),
  sessionId: S.NullOr(S.String),
  sessionOwned: S.Boolean,
  lastResponseId: S.NullOr(S.String),
  snoozedUntil: S.optional(S.NullOr(S.Finite)),
  settledAt: S.optional(S.NullOr(S.Finite)),
  pinnedAt: S.optional(S.NullOr(S.Finite)),
  returnedAt: S.optional(S.NullOr(S.Finite)),
});
const chatDevice = S.Struct({ id: S.String, name: S.String });
const chatListing = S.Struct({ ...chatMetadata.fields, lastMessageAt: S.optional(S.Finite) });
const chatTurnItem = S.Union([
  S.Struct({
    kind: S.Literal("text"),
    id: S.optional(S.String),
    text: S.String,
    sender: S.optional(chatSender),
  }),
  S.Struct({
    kind: S.Literal("step"),
    id: S.optional(S.String),
    step: toolStep,
    output: S.optional(S.String),
  }),
]);
export const chatChange = S.Struct({
  title: S.String,
  action: S.Literals(["created", "updated", "deleted", "trashed", "restored"]),
  target: S.Union([
    S.Struct({ kind: S.Literal("draft"), id: S.String, accountId: S.String }),
    S.Struct({ kind: S.Literal("thread"), id: S.String, accountId: S.String }),
    S.Struct({ kind: S.Literal("label"), id: S.String, accountId: S.String }),
    S.Struct({ kind: S.Literal("theme"), id: S.String }),
    S.Struct({
      kind: S.Literal("event"),
      id: S.String,
      accountId: S.String,
      url: S.NullOr(S.String),
    }),
  ]),
});
const chatContextMeta = S.Struct({
  subjects: array(S.String),
  count: S.Finite,
  kind: S.Literals(["mail", "sent", "draft", "mixed", "quote"]),
  items: S.optional(
    array(
      S.Struct({
        title: S.String,
        target: chatChange.fields.target,
      }),
    ),
  ),
});
const chatSentAttachment = S.Struct({
  id: S.optional(S.String),
  name: S.String,
  kind: S.Literals(["image", "file"]),
  size: S.Finite,
  thumb: S.optional(S.String),
});
export const delivery = S.optional(
  S.Union([
    S.Struct({
      kind: S.Literal("automation"),
      jobId: S.optional(S.String),
      name: S.optional(S.String),
      schedule: S.optional(S.String),
    }),
    S.Struct({
      kind: S.Literal("message"),
      from: S.optional(S.String),
      sessionId: S.optional(S.String),
      quiet: S.optional(S.Literal(true)),
    }),
  ]),
);
const chatTurn = S.Struct({
  id: S.String,
  role: S.Literals(["user", "assistant"]),
  text: S.String,
  items: S.optional(array(chatTurnItem)),
  changes: S.optional(array(chatChange)),
  context: S.optional(chatContextMeta),
  skill: S.optional(S.String),
  intent: S.optional(S.Literals(["queued", "steer", "promoted"])),
  attachments: S.optional(array(chatSentAttachment)),
  citations: S.optional(array(S.Struct({ text: S.String, comment: S.optional(S.String) }))),
  error: S.optional(S.String),
  forked: S.optional(S.Boolean),
  delivered: delivery,
  spoken: S.optional(S.Literal(true)),
  resumeFrom: S.optional(S.Struct({ runId: S.String, after: S.optional(S.Finite) })),
  startedAt: S.optional(S.Finite),
  finishedAt: S.optional(S.Finite),
});
const chat = S.Struct({ ...chatMetadata.fields, turns: array(chatTurn) });
const chatMessageMatch = S.Struct({
  id: S.String,
  turnId: S.String,
  role: S.Literals(["user", "assistant"]),
  snippet: S.String,
});
const openClawSetup = S.Struct({
  model: S.NullOr(S.String),
  fallbacks: S.NullOr(array(S.String)),
  thinking: S.NullOr(S.String),
  fast: S.NullOr(S.Union([S.Boolean, S.Literal("auto"), S.Literal("ultrafast")])),
  utilityModel: S.NullOr(S.String),
});
const openClawAgent = S.Struct({
  ...openClawSetup.fields,
  id: S.String,
  name: S.String,
  avatar: S.NullOr(S.String),
  emoji: S.NullOr(S.String),
});
const openClawModel = S.Struct({
  id: S.String,
  name: S.String,
  thinkingLevels: array(S.Struct({ id: S.String, label: S.String })),
  thinkingDefault: S.NullOr(S.String),
  fast: S.Boolean,
});
const openClawModels = S.Struct({
  defaults: openClawSetup,
  agents: array(openClawAgent),
  models: array(openClawModel),
});
const openClawChange = S.Struct({
  model: S.optional(S.NullOr(S.String)),
  fallbacks: S.optional(S.NullOr(array(S.String))),
  thinking: S.optional(S.NullOr(S.String)),
  fast: S.optional(S.NullOr(S.Literals([false, true, "auto", "ultrafast"]))),
  utilityModel: S.optional(S.NullOr(S.String)),
  name: S.optional(S.String),
  avatar: S.optional(S.NullOr(S.String)),
});

export const Agents = RpcGroup.make(
  Rpc.make("agent:providers", { success: providersState, error: RequestFailure }),
  Rpc.make("agent:refreshProviders", {
    payload: S.UndefinedOr(agentRef),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:updateSettings", {
    payload: S.StructWithRest(
      S.Struct({ owner: S.optional(S.String), selected: S.optional(S.String) }),
      [
        S.Record(
          S.String,
          S.UndefinedOr(
            S.Union([
              S.String,
              S.Record(S.String, S.Union([S.String, S.Boolean, array(S.String)])),
            ]),
          ),
        ),
      ],
    ),
    success: providersState,
    error: RequestFailure,
  }),
  Rpc.make("agent:add", {
    payload: S.Struct({ owner: S.optional(S.String), kind: S.String }),
    success: S.Struct({ id: S.String, state: providersState }),
    error: RequestFailure,
  }),
  Rpc.make("agent:remove", { payload: agentRef, success: providersState, error: RequestFailure }),
  Rpc.make("agent:send", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      requestId: S.String,
      input: S.String,
      sessionId: S.optional(S.String),
      title: S.optional(S.String),
      skill: S.optional(S.Struct({ name: S.String, path: S.optional(S.String) })),
      attachments: S.optional(array(chatAttachment)),
      previousResponseId: S.optional(S.String),
      chatId: S.optional(S.String),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:resume", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      requestId: S.String,
      sessionId: S.String,
      resumeFrom: S.optional(S.Struct({ runId: S.String, after: S.optional(S.Finite) })),
      chatId: S.optional(S.String),
    }),
    success: S.Struct({ resumed: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:watching", {
    payload: S.Struct({
      owner: S.optional(S.String),
      window: S.String,
      session: S.NullOr(S.String),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:presence", {
    payload: S.Struct({ owner: S.optional(S.String), window: S.String, active: S.Boolean }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:noteSent", {
    payload: S.Struct({ owner: S.optional(S.String), session: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:noteResolved", {
    payload: S.Struct({ owner: S.optional(S.String), session: S.String, id: S.optional(S.String) }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:notifyAsk", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      key: S.String,
      kind: agentNoticeKind,
      title: S.String,
      body: S.optional(S.String),
      chat: S.optional(S.String),
      session: S.optional(S.String),
      chatTitle: S.optional(S.String),
      taskName: S.optional(S.String),
      options: S.optional(array(S.String)),
      persona: S.optional(S.String),
      mark: S.optional(S.String),
      viewing: S.Boolean,
      appFocused: S.Boolean,
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:dismissNotification", {
    payload: S.Struct({
      owner: S.optional(S.String),
      id: S.optional(S.String),
      chat: S.optional(S.String),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:watch", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      sessions: array(watchedSession),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:delivered", {
    payload: S.Struct({
      owner: S.optional(S.String),
      sessionKey: S.String,
      kind: S.optional(S.Literals(["message", "approval", "question", "finished"])),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:stageAttachments", {
    payload: S.Struct({
      owner: S.optional(S.String),
      items: array(S.Struct({ name: S.String, mime: S.String, bytes: S.Uint8Array })),
    }),
    success: S.Struct({ attachments: array(chatAttachment), errors: array(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("agent:stagedAttachmentUri", {
    payload: S.Struct({ owner: S.optional(S.String), id: S.String, name: S.String }),
    success: S.Struct({ uri: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("agent:respondApproval", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      requestId: S.String,
      approvalId: S.String,
      decision: approvalDecision,
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:answerQuestion", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      requestId: S.String,
      questionId: S.String,
      answers: S.NullOr(S.Record(S.String, array(S.String))),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:steer", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      requestId: S.String,
      input: S.String,
    }),
    success: S.Struct({ accepted: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:cancel", {
    payload: S.Struct({ owner: S.optional(S.String), provider: S.String, requestId: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:skills", { payload: agentRef, success: array(skill), error: RequestFailure }),
  Rpc.make("agent:sessions", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      limit: S.Finite,
      everywhere: S.Boolean,
    }),
    success: chatSession,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("agent:relatedSessions", {
    payload: sessionRef,
    success: S.NullOr(array(relatedSession)),
    error: RequestFailure,
  }),
  Rpc.make("agent:sessionMessages", {
    payload: sessionRef,
    success: chatSessionMessage,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("agent:readFile", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      sessionId: S.String,
      href: S.String,
    }),
    success: S.Struct({ name: S.String, mimeType: S.String, data: S.String, size: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("agent:fork", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      sessionId: S.String,
      before: S.optional(S.Struct({ requestId: S.optional(S.String), fromEnd: S.Finite })),
    }),
    success: S.String,
    error: RequestFailure,
  }),
  Rpc.make("agent:retitle", {
    payload: S.Union([
      S.Struct({
        owner: S.optional(S.String),
        provider: S.String,
        sessionId: S.String,
        title: S.String,
      }),
      S.Struct({
        owner: S.optional(S.String),
        provider: S.String,
        sessionId: S.String,
        message: S.String,
      }),
    ]),
    success: S.NullOr(S.String),
    error: RequestFailure,
  }),
  Rpc.make("agent:talkStart", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      sessionId: S.NullOr(S.String),
    }),
    success: talkStart,
    error: RequestFailure,
  }),
  Rpc.make("agent:talkAudio", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      talkId: S.String,
      audio: S.String,
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:talkPlayed", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      talkId: S.String,
      mark: S.String,
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:talkEnd", {
    payload: S.Struct({ owner: S.optional(S.String), provider: S.String, talkId: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:browserView", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      sessionId: S.String,
      width: S.Finite,
      height: S.Finite,
      except: S.optional(S.String),
    }),
    success: S.NullOr(
      S.Union([
        S.Struct({
          targetId: S.String,
          url: S.NullOr(S.String),
          page: S.optional(S.String),
          profile: S.optional(S.String),
          unsupported: S.optional(S.Undefined),
          pending: S.optional(S.Undefined),
        }),
        S.Struct({
          targetId: S.optional(S.Undefined),
          url: S.Null,
          page: S.optional(S.String),
          profile: S.optional(S.String),
          unsupported: S.String,
          pending: S.optional(S.Undefined),
        }),
        S.Struct({
          targetId: S.optional(S.Undefined),
          url: S.Null,
          page: S.optional(S.String),
          profile: S.optional(S.String),
          unsupported: S.optional(S.Undefined),
          pending: S.Literal(true),
        }),
      ]),
    ),
    error: RequestFailure,
  }),
  Rpc.make("agent:browserInput", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      targetId: S.String,
      profile: S.optional(S.String),
      take: S.optional(S.Boolean),
      seq: S.optional(S.Finite),
      events: S.optional(array(S.Record(S.String, S.Unknown))),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:browserEvents", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      targetId: S.String,
      profile: S.optional(S.String),
      since: S.optional(S.Finite),
      run: S.optional(S.String),
      waitMs: S.Finite,
    }),
    success: S.NullOr(browserEvents),
    error: RequestFailure,
  }),
  Rpc.make("agent:browserUpload", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      targetId: S.String,
      profile: S.optional(S.String),
      files: array(S.Struct({ name: S.String, data: S.String })),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:deleteSession", {
    payload: sessionRef,
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:scheduled", { success: array(agentScheduledTasks), error: RequestFailure }),
  Rpc.make("agent:saveScheduled", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      id: S.NullOr(S.String),
      task: scheduledTaskInput,
    }),
    success: S.Struct({ id: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("agent:setScheduledEnabled", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      id: S.String,
      enabled: S.Boolean,
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:runScheduled", {
    payload: S.Struct({ owner: S.optional(S.String), provider: S.String, id: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:deleteScheduled", {
    payload: S.Struct({ owner: S.optional(S.String), provider: S.String, id: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("agent:scheduledRuns", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      id: S.String,
      limit: S.Finite,
    }),
    success: array(taskRun),
    error: RequestFailure,
  }),
  Rpc.make("agent:scheduledTargets", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      agent: S.String,
      channel: S.String,
    }),
    success: array(channelTarget),
    error: RequestFailure,
  }),
  Rpc.make("agent:scheduledModels", {
    payload: S.Struct({ owner: S.optional(S.String), provider: S.String, agent: S.String }),
    success: taskModels,
    error: RequestFailure,
  }),
  Rpc.make("agent:scheduledRunTranscript", {
    payload: S.Struct({
      owner: S.optional(S.String),
      provider: S.String,
      id: S.String,
      runId: S.String,
    }),
    success: chatSessionMessage,
    error: RequestFailure,
    stream: true,
  }),
  Rpc.make("agent:channels", {
    success: S.Struct({ channels: array(agentChannel), relayUrl: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("agent:makeChannel", {
    payload: S.Struct({ owner: S.optional(S.String), label: S.String }),
    success: S.Struct({ channel: agentChannel, token: S.String, relayUrl: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("agent:deleteChannel", {
    payload: S.Struct({ owner: S.optional(S.String), id: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
);
export const Chats = RpcGroup.make(
  Rpc.make("chats:list", {
    payload: S.UndefinedOr(S.Struct({ owner: S.String })),
    success: S.Struct({ chats: array(chatListing), device: chatDevice }),
    error: RequestFailure,
  }),
  Rpc.make("chats:get", {
    payload: S.Struct({ id: S.String, owner: S.optional(S.String) }),
    success: S.NullOr(chat),
    error: RequestFailure,
  }),
  Rpc.make("chats:search", {
    payload: S.Struct({ query: S.String, owner: S.optional(S.String) }),
    success: array(chatMessageMatch),
    error: RequestFailure,
  }),
  Rpc.make("chats:save", {
    payload: S.Struct({
      chat: chatMetadata,
      turnIds: array(S.String),
      turns: array(chatTurn),
      removed: array(S.String),
      settled: S.Boolean,
      owner: S.String,
      recovering: S.optional(S.Literal(true)),
    }),
    error: RequestFailure,
  }),
  Rpc.make("chats:delete", {
    payload: S.Struct({ owner: S.String, id: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("chats:adopt", {
    payload: S.Struct({ owner: S.String, from: S.String, into: S.String }),
    success: S.NullOr(chat),
    error: RequestFailure,
  }),
);
export const OpenClaw = RpcGroup.make(
  Rpc.make("agent:connectOpenClaw", {
    payload: S.Union([
      S.Struct({ agent: S.String, code: S.String, owner: S.optional(S.String) }),
      S.Struct({ agent: S.String, url: S.String, token: S.String, owner: S.optional(S.String) }),
    ]),
    success: providersState,
    error: RequestFailure,
  }),
  Rpc.make("agent:allowOpenClawFullAccess", {
    payload: S.Struct({ agent: S.String, owner: S.optional(S.String) }),
    success: providersState,
    error: RequestFailure,
  }),
  Rpc.make("agent:allowOpenClawOwner", {
    payload: S.Struct({ agent: S.String, owner: S.optional(S.String) }),
    success: providersState,
    error: RequestFailure,
  }),
  Rpc.make("agent:openClawModels", {
    payload: S.Struct({ agent: S.String, owner: S.optional(S.String) }),
    success: S.NullOr(openClawModels),
    error: RequestFailure,
  }),
  Rpc.make("agent:changeOpenClaw", {
    payload: S.Struct({
      agent: S.String,
      gatewayAgent: S.NullOr(S.String),
      change: openClawChange,
      owner: S.optional(S.String),
    }),
    error: RequestFailure,
  }),
);
export const Hermes = RpcGroup.make(
  Rpc.make("agent:connectHermes", {
    payload: S.Struct({
      agent: S.String,
      baseUrl: S.String,
      apiKey: S.String,
      owner: S.optional(S.String),
    }),
    success: providersState,
    error: RequestFailure,
  }),
);
export const Varys = RpcGroup.make(
  Rpc.make("agent:connectVarys", {
    payload: S.Union([
      S.Struct({ agent: S.String, link: S.String, owner: S.optional(S.String) }),
      S.Struct({ agent: S.String, address: S.String, code: S.String, owner: S.optional(S.String) }),
    ]),
    success: providersState,
    error: RequestFailure,
  }),
  Rpc.make("agent:disconnectVarys", {
    payload: S.Struct({ agent: S.String, owner: S.optional(S.String) }),
    success: S.Struct({ state: providersState, notice: S.optional(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("agent:varysRelay", {
    payload: S.Struct({ agent: S.String, owner: S.optional(S.String) }),
    success: providersState,
    error: RequestFailure,
  }),
);
