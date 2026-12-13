export { backendCache } from "./runtime/cache.ts";
export { localState } from "./runtime/local-state.ts";
export { serviceSession } from "./identity/service-session.ts";
export { attempt, evaluate } from "./runtime/effects.ts";
export { subscribe, supervised, background } from "./runtime/background.ts";
export type { CoreExtension, ExtensionContext, ExtensionOperations } from "./runtime/extensions.ts";
export { extensionManifest, type ExtensionManifest } from "@otter/contracts/extensions";

export type {
  AgentContext,
  AgentId,
  AgentSecrets,
  AgentSettings,
  AgentSettingsView,
  AgentType,
  ChatFile,
  CheckedStatus,
  ProvidersState,
  ProviderSnapshot,
  ResumeTurnInput,
  RuntimeMode,
  SendTurnInput,
  ToolStep,
} from "./agents/types.ts";
export {
  extensionAgent,
  agentSettings,
  providersState,
  refreshProvider,
  saveAgentSettings,
  updateProviderSettings,
} from "./agents/providers.ts";
export { getCoreLabValue, isUserExtensionEnabled, isUserModuleEnabled } from "./runtime/modules.ts";
export { onDriveChange, onOtterAccountChange, relayRequest } from "./identity/otter-account.ts";
export { deleteAgentChannel, makeAgentChannel } from "./agents/channels.ts";

export { fromBase64, sha256Hex, toBase64, utf8Decode, utf8Encode } from "./runtime/bytes.ts";
export { readJson, writeJson } from "./runtime/json-file.ts";
export { broadcast } from "./runtime/events.ts";
export { logger, UserError } from "./runtime/logger.ts";
export { platform, interactionsFor } from "./runtime/platform.ts";
export type { LanguageDetection, Platform, TranslationResult } from "./runtime/platform.ts";
export { invitations } from "./calendar/invitations.ts";
export { NoCalendarAccess } from "./mail/providers/provider.ts";
export type { RsvpResponse } from "./mail/providers/provider.ts";
export { getAccount, listAccounts } from "./mail/accounts/account-store.ts";
export { ATTACHMENTS_DIR, dataUrl, readAttachment, stageAttachment } from "./agents/attachments.ts";
export { chatFile, chatFilePath, downloadChatFile } from "./agents/files.ts";
export {
  TOOL_OUTPUT_CHARS,
  claudeStep,
  codexStep,
  hermesStep,
  openClawStep,
  sentence,
} from "./agents/steps.ts";
export { TextStream } from "./agents/text-stream.ts";
export {
  agentToolNames,
  agentTools,
  cancelToolApprovals,
  hostsTools,
  runAgentTool,
} from "./agents/tools/index.ts";
export { REMOTE_TOOL_INSTRUCTIONS } from "./agents/instructions.ts";
export type { AgentTool, ToolCaller, ToolFiles } from "./agents/tools/index.ts";
export { optInt, optStr } from "./agents/tools/tool.ts";
export type {
  AgentRun,
  ApprovalDecision,
  ApprovalRequest,
  BrowserEvents,
  BrowserInput,
  BrowserView,
  BrowserViewRequest,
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
  ProviderSettings,
  ScheduleSupport,
  Skill,
  TalkEvent,
  TalkStart,
  TalkSupport,
  WatchedSession,
} from "./agents/types.ts";
export { getAttachmentData, hasCachedAttachment } from "./mail/storage/attachment-cache.ts";
export { cachedMessage, cachedThread, fetchMessage } from "./mail/queries.ts";
export { getMessageLabelIds } from "./mail/storage/mail-store.ts";
export { getOtterUser, getSessionToken } from "./identity/otter-account.ts";
export { buildMime, formatAddress } from "./mail/outgoing.ts";
export { getSettings, updateSettings } from "./preferences/settings-store.ts";
export type { AppSettings } from "./preferences/settings-store.ts";

export { agentActivity, type AgentActivity } from "./agents/activity.ts";
