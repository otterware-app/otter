import { closePageRef } from "@otter/extension-browser/ui/store";

export type * from "./types";
export { useOpenWorkspace } from "./workspaces";
export { NavGlyph } from "../shell/app-icons";
export { ChatMarkdown as Markdown } from "../shell/markdown";
export { useCommandHandlers, useCommandScope } from "../keybindings/dispatch";
export { useShortcutLabel } from "../keybindings/store";

export { openLink, setTabWaiting } from "@otter/extension-browser/ui/store";
/** Closes a browser tab as its × would: the panel goes with its last tab. */
export const closeTab = (id: string) => closePageRef.current(id);
export const siteOrigin = window.desktopBridge.platform === "web" ? location.origin : null;
export const openExternal = (url: string) => window.desktopBridge.openExternal(url);
export { features } from "../features";
export { isModClick } from "../keybindings/keys";
export { mailApi } from "@otter/extension-mail/client/api";
export type { ProviderSnapshot } from "@otter/extension-agents/client/api";
export { useCapabilities } from "@otter/extension-mail/client/capabilities";
export { useDefaultCalendar } from "@otter/extension-calendar/ui/calendars";
export type { MessageDetail, MessageSummary } from "@otter/extension-mail/client/types";
export { searchableSetting } from "../settings/settings-catalog";
export { PictureError, mailboxPicture } from "../settings/mailbox-picture-image";

export {
  Command,
  LocalAgentSettings,
  ModelsSection,
  type LocalAgentRuntime,
} from "@otter/extension-agents/ui/settings/agent-settings-kit";
export { osNames } from "../os-names";
export { decodeEntities, htmlToText } from "@otter/extension-mail/ui/text";
