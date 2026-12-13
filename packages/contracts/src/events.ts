import type { ShellEvents } from "./shell.ts";
import type {
  AgentId,
  AgentNoticeKind,
  AgentRun,
  ChatEvent,
  ProvidersState,
  TalkEvent,
} from "./agent-model.ts";
import type { OtterAccountState } from "./index.ts";
import type { AppSettings } from "./settings.ts";
import type { ErrorReportsConfig } from "./support.ts";
import type { SendResult } from "./mail-operations.ts";

export type DeliveryOutcome = { accountId: string; subject: string } & (
  | Extract<SendResult, { status: "sent" | "uncertain" }>
  | { status: "failed"; reason: string; savedToDrafts: boolean }
);

type Owned = { owner?: string };

export interface AgentInAppNotice extends Owned {
  id: string;
  kind: AgentNoticeKind;
  title: string;
  body?: string;
  chat?: string;
  agentName: string;
}

export type StartedRun = AgentRun & Owned & { provider: AgentId };
export type NotificationAction = Owned & {
  id?: string;
  chat?: string;
  action?: string;
  reply?: string;
};

export interface Events extends ShellEvents {
  "catalog:changed": { owner: string };
  "otter:state": OtterAccountState;
  "settings:changed": AppSettings;
  "preferences:uiChanged": Record<string, string>;
  "errorReports:changed": ErrorReportsConfig;
  "connections:changed": void;
  "keybindings:updated": void;
  "agent:providersChanged": ProvidersState & Owned;
  "agent:inAppNotice": AgentInAppNotice;
  "agent:runStarted": StartedRun;
  "agent:sessionRead": Owned & { provider: AgentId; sessionId: string; cursor: string };
  "agent:chatEvent": ChatEvent & Owned;
  "agent:talkEvent": TalkEvent & Owned;
  "chats:changed": Owned & { ids: string[] };
  "notification:action": NotificationAction;
  "calendar:changed": { accountId: string };
  "gmail:accounts-changed": void;
  "gmail:sync-started": void;
  "gmail:mail-changed": void;
  "gmail:messages-deleted": { accountId: string; messageIds: string[] };
  "gmail:schedule-changed": void;
  "gmail:schedule-failed": void;
  "gmail:write-failed": { channel: string; message: string };
  "gmail:delivery": DeliveryOutcome;
  "todoist:changed": void;
  "todoist:tasksChanged": { completedId: string } | undefined;
  "translation:settingsChanged": Pick<AppSettings, "autoTranslate" | "readLanguages"> | undefined;
  "otterAccounting:account": null;
  "otterAccounting:changed": null;
  "otterDrive:account": null;
  "otterDrive:changed": null;
}
