export { startCore, type Core, type CoreOptions } from "./runtime/core.ts";
export { backendCache } from "./runtime/cache.ts";
export { localState } from "./runtime/local-state.ts";
export { broadcast } from "./runtime/events.ts";
export type { Operations } from "./runtime/effects.ts";
export type { CoreExtension, ExtensionContext } from "./runtime/extensions.ts";
export { fromBase64, toBase64 } from "./runtime/bytes.ts";
export {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SIGNED_OUT_MESSAGE,
  SignInCancelledError,
  SignInTimedOutError,
} from "./identity/google.ts";
export { GRAPH_ME_URL, OUTLOOK_SIGNED_OUT_MESSAGE, signInFromMe } from "./identity/microsoft.ts";
export { readJson, writeJson } from "./runtime/json-file.ts";
export { logger, UserError } from "./runtime/logger.ts";
export type * from "./runtime/platform.ts";
export type { CoreModule } from "./runtime/modules.ts";
export { getCoreLabValue, isUserModuleEnabled } from "./runtime/modules.ts";
export { oauthTokens } from "./mail/accounts/oauth-tokens.ts";
export * as accountStore from "./mail/accounts/account-store.ts";
export * as mailStore from "./mail/storage/mail-store.ts";
export { writesUnderway } from "./runtime/writes.ts";
export { ATTACHMENTS_DIR, dataUrl, readAttachment } from "./agents/attachments.ts";
export type { AgentInAppNotice } from "@otter/contracts/events";
export type { AgentNoticeKind } from "@otter/contracts/agent-model";
export { TOOL_OUTPUT_CHARS, claudeStep, codexStep } from "./agents/steps.ts";
export { TextStream } from "./agents/text-stream.ts";
export { chatFile, chatFilePath, MAX_CHAT_FILE_BYTES } from "./agents/files.ts";
export {
  OTTER_TOOLS_SERVER,
  agentTools,
  cancelToolApprovals,
  runAgentTool,
  type AgentTool,
  type ToolCaller,
  type ToolFiles,
} from "./agents/tools/index.ts";
export * from "./agents/types.ts";
export { getAttachmentBytes } from "./mail/storage/attachment-cache.ts";
export { addDemoAgents } from "./fake/demo-agents.ts";
export { addDemoMailboxes } from "./fake/demo-mailboxes.ts";
export { errorReportsConfig, type ErrorReportsConfig } from "./support/error-reports.ts";
export { KEYBINDINGS_FILE } from "./preferences/keybindings-store.ts";
export { turnedOffMailboxes } from "./mail/visibility.ts";
export { syncAllAccounts } from "./mail/sync/mail-sync.ts";
export {
  getSettings,
  onSettingsChanged,
  updateSettings,
  type AppSettings,
} from "./preferences/settings-store.ts";
export type * from "@otter/contracts/mail-model";

export { signInWithSession, clearOtterSession } from "./identity/otter-account.ts";
