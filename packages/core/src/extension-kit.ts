export { extensionManifest, type ExtensionManifest } from "@otter/contracts/extensions";
export type {
  CoreExtension,
  ExtensionContext,
  ExtensionOperations,
} from "@otter/runtime/extensions";
export type { ConnectionProvider } from "@otter/runtime/connections/registry";
export type { Platform } from "@otter/runtime/platform";
export { interactionsFor } from "@otter/runtime/interactions";
export {
  connectionFailure,
  providerFailure,
  ProviderOffline,
  ProviderSignedOut,
  ProviderTimedOut,
  providerRefusal,
  type ProviderFailure,
  retryAt,
} from "@otter/runtime/connections/provider-failure";
export { attempt, evaluate } from "@otter/runtime/effects";
export { subscribe, supervised, background } from "@otter/runtime/background";
export { broadcast } from "@otter/runtime/events";
export { logger, UserError } from "@otter/runtime/logger";
export { backendState } from "@otter/runtime/scope";
export { localState } from "@otter/runtime/local-state";
export { readJson } from "@otter/runtime/json-file";
export { commit, commitLater } from "@otter/runtime/writes";
export { fromBase64, sha256Hex, toBase64, utf8Decode, utf8Encode } from "@otter/shared/bytes";

export { activeAccountDataId, accountDataId, captureAccount } from "@otter/runtime/account-copy";
export { canImportLocalPreferences } from "@otter/runtime/identity/account-sync";
export { serviceSession } from "@otter/runtime/identity/service-session";
export {
  getOtterUser,
  onDriveChange,
  onOtterAccountChange,
  relayRequest,
} from "@otter/runtime/identity/otter-account";

export { selectMailFile, selectedMessageLink } from "@otter/extension-mail/core/sharing";

export type {
  AgentContext,
  AgentId,
  AgentRun,
  AgentSecrets,
  AgentSettings,
  AgentType,
  ApprovalDecision,
  ApprovalRequest,
  BrowserEvents,
  BrowserView,
  ChatAttachment,
  ChatEvent,
  ChatProvider,
  ChatQuestion,
  ChatSession,
  ChatSessionMessage,
  Emit,
  ForkPoint,
  ProviderModel,
  ProviderModelOption,
  RuntimeMode,
  ScheduleSupport,
  SendTurnInput,
  Skill,
  TalkEvent,
  TalkStart,
  ToolStep,
  WatchedSession,
} from "@otter/contracts/agent-provider";
export {
  extensionAgent,
  agentSettings,
  providersState,
  saveAgentSettings,
} from "@otter/extension-agents/core/providers";
export {
  agentActivity,
  makeAgentActivity,
  type AgentActivity,
} from "@otter/extension-agents/core/activity";
export { gatewayConnectionProvider } from "@otter/extension-agents/core/connections";
export { deleteAgentChannel, makeAgentChannel } from "@otter/extension-agents/core/channels";
export { dataUrl, readAttachment, TurnRefused } from "@otter/extension-agents/core/attachments";
export { chatFile, chatFilePath, downloadChatFile } from "@otter/extension-agents/core/files";
export { REMOTE_TOOL_INSTRUCTIONS } from "@otter/extension-agents/core/instructions";
export { TextStream } from "@otter/extension-agents/core/text-stream";
export {
  TOOL_OUTPUT_CHARS,
  claudeStep,
  codexStep,
  hermesStep,
  openClawStep,
  sentence,
} from "@otter/extension-agents/core/steps";
export {
  agentTools,
  hostsTools,
  runAgentTool,
  type AgentTool,
  type ToolCaller,
} from "@otter/extension-agents/core/tools/index";
export { optInt, optStr } from "@otter/runtime/tool-input";
export { makeSqlClient } from "@otter/runtime/sql-client";

export { httpClient, httpCause, sdkFetch } from "@otter/runtime/http";

export { Device, deviceInfo, Files, Secrets, Notifications } from "@otter/runtime/services";

export { captureContext, bindCallback } from "@otter/runtime/scope";
