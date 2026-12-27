import { RequestFailure } from "../failures.ts";
import * as S from "effect/Schema";
import { otterAccountState } from "./account.ts";
import { appSettings } from "../settings.ts";
import { errorReportsConfig } from "./support.ts";
import { array } from "./schema.ts";
import {
  providersState,
  delivery,
  agentNoticeKind,
  toolStep,
  chatChange,
  approvalDecision,
  chatSessionMessage,
} from "./agents.ts";

const agentInAppNotice = S.Struct({
  id: S.String,
  kind: agentNoticeKind,
  title: S.String,
  body: S.optional(S.String),
  chat: S.optional(S.String),
  agentName: S.String,
  owner: S.optional(S.String),
});
const startedRun = S.Struct({
  sessionId: S.String,
  requestId: S.String,
  chat: S.optional(S.Struct({ title: S.String })),
  deliveredAt: S.optional(S.Finite),
  delivery,
  owner: S.optional(S.String),
  provider: S.String,
});
const backgroundWork = S.Struct({
  sessionId: S.String,
  waiting: S.Boolean,
  commands: array(
    S.Struct({
      id: S.String,
      title: S.optional(S.String),
      startedAt: S.optional(S.Finite),
    }),
  ),
});
const approvalRequest = S.Struct({
  id: S.String,
  kind: S.Literals(["tool", "command", "fileChange", "permission"]),
  title: S.String,
  detail: S.optional(S.String),
  reason: S.optional(S.String),
  choices: array(approvalDecision),
});
const chatQuestion = S.Struct({
  id: S.String,
  questions: array(
    S.Struct({
      id: S.String,
      header: S.String,
      question: S.String,
      options: array(S.Struct({ label: S.String, description: S.optional(S.String) })),
      multiSelect: S.Boolean,
      secret: S.Boolean,
    }),
  ),
  expiresAt: S.Finite,
});
const notificationAction = S.Struct({
  owner: S.optional(S.String),
  id: S.optional(S.String),
  chat: S.optional(S.String),
  action: S.optional(S.String),
  reply: S.optional(S.String),
});
const deliveryOutcome = S.Union([
  S.Struct({
    accountId: S.String,
    subject: S.String,
    status: S.Literal("sent"),
    messageId: S.optional(S.String),
  }),
  S.Struct({ accountId: S.String, subject: S.String, status: S.Literal("uncertain") }),
  S.Struct({
    accountId: S.String,
    subject: S.String,
    status: S.Literal("failed"),
    reason: S.String,
    savedToDrafts: S.Boolean,
  }),
]);

export const events = {
  "catalog:changed": S.Struct({ owner: S.String }),
  "otter:state": otterAccountState,
  "settings:changed": appSettings,
  "preferences:uiChanged": S.Record(S.String, S.String),
  "errorReports:changed": errorReportsConfig,
  "connections:changed": S.Void,
  "keybindings:updated": S.Void,
  "agent:providersChanged": S.Struct({ ...providersState.fields, owner: S.optional(S.String) }),
  "agent:inAppNotice": agentInAppNotice,
  "agent:runStarted": startedRun,
  "agent:sessionRead": S.Struct({
    owner: S.optional(S.String),
    provider: S.String,
    sessionId: S.String,
    cursor: S.String,
  }),
  "agent:backgroundWork": S.Struct({
    owner: S.optional(S.String),
    provider: S.String,
    work: array(backgroundWork),
  }),
  "agent:chatEvent": S.Union([
    S.Struct({
      requestId: S.String,
      type: S.Literal("resumePoint"),
      resumeFrom: S.Struct({ runId: S.String, after: S.optional(S.Finite) }),
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("session"),
      sessionId: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("title"),
      title: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("delta"),
      id: S.optional(S.String),
      text: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("text"),
      id: S.String,
      text: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("tool"),
      id: S.optional(S.String),
      step: toolStep,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("toolResult"),
      id: S.optional(S.String),
      output: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("change"),
      change: chatChange,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("approval"),
      approval: approvalRequest,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("approvalResolved"),
      approvalId: S.String,
      expired: S.optional(S.Boolean),
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("question"),
      question: chatQuestion,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("questionResolved"),
      questionId: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("transcript"),
      messages: array(chatSessionMessage),
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("steerReturned"),
      text: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("waiting"),
      subagents: S.NullOr(array(S.NullOr(S.String))),
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("done"),
      responseId: S.NullOr(S.String),
      owner: S.optional(S.String),
    }),
    S.Struct({
      requestId: S.String,
      type: S.Literal("error"),
      message: S.String,
      owner: S.optional(S.String),
    }),
  ]),
  "agent:talkEvent": S.Union([
    S.Struct({ talkId: S.String, type: S.Literal("ready"), owner: S.optional(S.String) }),
    S.Struct({
      talkId: S.String,
      type: S.Literal("audio"),
      audio: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({ talkId: S.String, type: S.Literal("clear"), owner: S.optional(S.String) }),
    S.Struct({
      talkId: S.String,
      type: S.Literal("mark"),
      name: S.String,
      owner: S.optional(S.String),
    }),
    S.Struct({
      talkId: S.String,
      type: S.Literal("transcript"),
      role: S.Literals(["user", "assistant"]),
      text: S.String,
      final: S.Boolean,
      owner: S.optional(S.String),
    }),
    S.Struct({
      talkId: S.String,
      type: S.Literal("closed"),
      error: S.optional(S.String),
      owner: S.optional(S.String),
    }),
  ]),
  "chats:changed": S.Struct({ owner: S.optional(S.String), ids: array(S.String) }),
  "notification:action": notificationAction,
  "calendar:changed": S.Struct({ accountId: S.String }),
  "gmail:accounts-changed": S.Void,
  "gmail:sync-started": S.Void,
  "gmail:mail-changed": S.Void,
  "gmail:messages-deleted": S.Struct({ accountId: S.String, messageIds: array(S.String) }),
  "gmail:schedule-changed": S.Void,
  "gmail:schedule-failed": S.Void,
  "gmail:write-failed": S.Struct({ channel: S.String, failure: RequestFailure }),
  "gmail:delivery": deliveryOutcome,
  "todoist:changed": S.Void,
  "todoist:tasksChanged": S.UndefinedOr(S.Struct({ completedId: S.String })),
  "translation:settingsChanged": S.UndefinedOr(
    S.Struct({ readLanguages: array(S.String), autoTranslate: S.Boolean }),
  ),
  "otterAccounting:account": S.Null,
  "otterAccounting:changed": S.Null,
  "otterDrive:account": S.Null,
  "otterDrive:changed": S.Null,
  "settings:open": S.Void,
  "window:closeRequest": S.Void,
  "window:fullScreen": S.Boolean,
  "agent:openChat": S.Union([S.String, S.Struct({ id: S.String, owner: S.String })]),
  "calendar:openEvent": S.Struct({
    accountId: S.String,
    calendarId: S.String,
    id: S.String,
    startMs: S.Finite,
  }),
  "edit:undo": S.Void,
  "edit:redo": S.Void,
  "keybindings:keydown": S.Struct({
    key: S.String,
    metaKey: S.optional(S.Boolean),
    ctrlKey: S.optional(S.Boolean),
    shiftKey: S.optional(S.Boolean),
    altKey: S.optional(S.Boolean),
  }),
  "nav:back": S.Void,
  "nav:forward": S.Void,
  "compose:mailto": S.Void,
  "mail:open": S.Void,
  "mail:syncNow": S.Void,
  "trackpad:scroll-begin": S.Void,
  "trackpad:scroll-end": S.Void,
  "updates:checkRequested": S.Void,
  "support:open": S.Void,
};
