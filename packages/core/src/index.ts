export { relayClient } from "@otter/runtime/identity/relay-transport";
export { hostLayer, type HostLayer } from "@otter/runtime/host";
export { httpClient, httpCause } from "@otter/runtime/http";
export { requestFailure } from "@otter/runtime/connections/provider-failure";
export { startCore, type Core, type CoreOptions } from "./core.ts";
export { Files } from "@otter/runtime/services";
export { backendState, bindCallback } from "@otter/runtime/scope";
export { localState } from "@otter/runtime/local-state";
export { broadcast } from "@otter/runtime/events";
export type { Operations } from "@otter/runtime/effects";
export type { CoreExtension, ExtensionContext } from "@otter/runtime/extensions";
export { fromBase64, toBase64 } from "@otter/shared/bytes";
export {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SIGNED_OUT_MESSAGE,
  SignInCancelledError,
  SignInTimedOutError,
} from "@otter/runtime/identity/google";
export {
  GRAPH_ME_URL,
  OUTLOOK_SIGNED_OUT_MESSAGE,
  signInFromMe,
} from "@otter/runtime/identity/microsoft";
export { readJson, writeJson } from "@otter/runtime/json-file";
export { logger, UserError } from "@otter/runtime/logger";
export type * from "@otter/runtime/platform";
export type { CoreModule } from "@otter/runtime/modules";
export { getCoreLabValue } from "@otter/runtime/modules";
export { oauthTokens } from "@otter/runtime/connections/oauth-tokens";
export { captureAuthorization, captureMailbox } from "@otter/runtime/connections/account-store";
export { writesUnderway } from "@otter/runtime/writes";
export { ATTACHMENTS_DIR, dataUrl, readAttachment } from "@otter/extension-agents/core/attachments";
export type { AgentInAppNotice } from "@otter/contracts/events";
export type { AgentNoticeKind } from "@otter/contracts/agent-model";
export { TOOL_OUTPUT_CHARS, claudeStep, codexStep } from "@otter/extension-agents/core/steps";
export { TextStream } from "@otter/extension-agents/core/text-stream";
export { chatFile, chatFilePath, MAX_CHAT_FILE_BYTES } from "@otter/extension-agents/core/files";
export {
  OTTER_TOOLS_SERVER,
  agentTools,
  cancelToolApprovals,
  runAgentTool,
  type AgentTool,
  type ToolCaller,
  type ToolFiles,
} from "@otter/extension-agents/core/tools/index";
export * from "@otter/contracts/agent-provider";
export { selectedAttachmentBytes } from "@otter/extension-mail/core/sharing";
export { addDemoAgents } from "./fake/demo-agents.ts";
export { addDemoMailboxes } from "./fake/demo-mailboxes.ts";
export { errorReportsConfig, type ErrorReportsConfig } from "@otter/runtime/support/error-reports";
export { KEYBINDINGS_FILE } from "@otter/runtime/preferences/keybindings-store";
export { turnedOffMailboxes } from "@otter/extension-mail/core/visibility";
export { syncAllAccounts } from "@otter/extension-mail/core/sync/mail-sync";
export {
  readSettings,
  onSettingsChanged,
  changeSettings,
  type AppSettings,
} from "@otter/runtime/preferences/settings-store";
export type * from "@otter/contracts/mail-model";

export { signInWithSession, clearOtterSession } from "@otter/runtime/identity/otter-account";

export { BackendScope } from "@otter/runtime/background";
