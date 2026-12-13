import type { ExtensionManifest } from "@otter/contracts/extensions";
import type { ComponentType, ReactNode, RefObject } from "react";
import type { SettingsPane } from "../app-api";
import type { CloseTabs } from "../home/use-commands";
import type { HomeBrowser } from "../home/use-browser";
import type { MailWorkspace } from "../home/use-mail-workspace";
import type { MailboxTab } from "../mailboxes";
import type { AppMode, ShellSpace } from "../shell/spaces";
import type { MailboxOption } from "../shell/top-bar";

import type { MessageDetail, MessageSummary } from "@otter/extension-mail/client/types";
import type {
  AgentSettingsPatch,
  ProviderSnapshot,
  ProvidersState,
} from "@otter/extension-agents/client/api";
import type { AgentTraits } from "@otter/contracts/agent-model";

export type MailSlots = {
  messageCards?: readonly ComponentType<MessageCardProps>[];
  useMessageBody?: (input: MessageBodyInput) => MessageBodyOutput;
  useMessageNote?: (input: MessageNoteInput) => MessageNoteOutput;
  /** Links in a body it answers in place instead of opening (an invite's Yes / No / Maybe). */
  bodyLinks?: BodyLinks;
  useConversation?: (input: ConversationInput) => ConversationOutput;
  messageActions?: readonly MessageAction[];
};

export type MailFeature = MailSlots & {
  id: string;
  name: string;
  description: string;
  keywords?: string;
  Settings?: ComponentType;
};

export type UiExtension = MailSlots & {
  manifest: ExtensionManifest;
  Icon?: ComponentType<{ className?: string }>;
  /**
   * Whether this app has what it needs right now (`features`), beyond its
   * manifest's `platforms`; absent → yes. An app hides what it hasn't.
   */
  available?: () => boolean;
  agent?: AgentContribution;
  mailFeatures?: readonly MailFeature[];
  commands?: readonly PaletteCommand[];
  /** What ⌘K finds of its own for the text typed (Drive's documents), under `label`. */
  paletteSearch?: PaletteSearch;
  Dialogs?: ComponentType;
  connection?: ConnectionContribution;
  accountService?: { item: string; target: string };
  modules?: readonly (WorkspaceContribution | ShellContribution)[];
};

export type ModuleSettingsProps = {
  item?: string;
  onSelect: (item?: string) => void;
};

type ModuleSurface = {
  id: string;
  Icon: ComponentType<{ selected?: boolean; className?: string }>;
  Settings?: ComponentType<ModuleSettingsProps>;
  acceptsLocation?: (location: string) => boolean;
};

export type WorkspaceContribution = ModuleSurface & {
  Sidebar: ComponentType<WorkspaceProps>;
  Main: ComponentType<WorkspaceMainProps>;
};

/** Bundled surfaces with direct access to shell navigation and window controls. */
export type ShellContribution = ModuleSurface & {
  mode: Exclude<AppMode, `workspace:${string}`>;
  space?: ShellSpace;
  open?: (actions: ShellNavigation) => void;
  Appearance?: ComponentType;
  Sidebar: ComponentType<ShellSidebarProps>;
  Main?: ComponentType<ShellMainProps>;
};

export type ShellNavigation = {
  resumeMail: () => void;
  resumeChats: () => void;
  go: (to?: Partial<WorkspaceLocation>) => void;
};

export type ShellSidebarProps = WorkspaceProps & {
  tabs: MailboxTab[];
  spaceId: string | null;
  options: MailboxOption[];
  mailbox: string | null;
  composing: boolean;
  searching: boolean;
  onGo: (spaceId: string, labelId?: string) => void;
  onMoveMailbox: (id: string, target: string, after: boolean) => void;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onCompose: () => void;
  onSearch: () => void;
  onOpenSettings: (pane?: SettingsPane, item?: string) => void;
};

export type ShellMainProps = WorkspaceMainProps & {
  closeTabs: CloseTabs;
  chatInputRef: RefObject<HTMLTextAreaElement | null>;
  browser: HomeBrowser;
  onNavigate: MailWorkspace["links"]["openChatChange"];
};

export type WorkspaceLocation = { location: string; item: string | null };

export type WorkspaceProps = WorkspaceLocation & {
  /** Moves within the workspace (the item clears unless given). */
  go: (to: Partial<WorkspaceLocation>, replace?: boolean) => void;
};

export type WorkspaceMainProps = WorkspaceProps & {
  titleLeading: ReactNode;
  titleTrailing: ReactNode;
};

export type ConnectionContribution = {
  provides: string;
  Settings: ComponentType;
};

export type MessageTarget = { accountId: string; messageId: string; subject: string };

export type MessageCardProps = {
  accountId: string;
  summary: MessageSummary;
  detail: MessageDetail;
  onTrash?: () => void;
};

export type MessageBodyInput = {
  accountId: string;
  detail: MessageDetail | undefined;
  enabled: boolean;
};

export type MessageBodyOutput = {
  banner?: ReactNode;
  bodyHtml?: string | null;
  bodyText?: string | null;
  /** Attachments it shows itself (an invitation's .ics, as its card). */
  hiddenAttachmentIds?: readonly string[];
};

/** A message shown open (with its detail) or folded (without). */
export type MessageNoteInput = {
  accountId: string;
  summary: MessageSummary;
  detail: MessageDetail | undefined;
  enabled: boolean;
};

export type MessageNoteOutput = {
  /** Stands in for the whole message: one line in the conversation (an answer to an invitation). */
  note?: MessageNote;
  /** Still working out `note`: an open message waits rather than flash in and fold away. */
  pending?: boolean;
};

export type MessageNote = { icon: ReactNode; text: ReactNode };

export type BodyLinks = {
  applies(detail: MessageDetail): boolean;
  answer(href: string): string | null;
  open(messageId: string, answer: string): void;
};

export type ConversationInput = {
  accountId: string;
  messageId: string | null;
  message: MessageDetail | undefined;
  enabled: boolean;
};

export type ConversationOutput = {
  wrap?: (children: ReactNode) => ReactNode;
  menuItems?: ReactNode;
};

export type MessageAction = {
  id: string;
  label: string;
  menuLabel?: string;
  Icon: ComponentType<{ className?: string }>;
  toolbar?: boolean;
  run(target: MessageTarget): void;
};

export type PaletteSearch = {
  label: string;
  local?: boolean;
  search(query: string): Promise<PaletteResult[]>;
};
export type PaletteResult = PaletteCommand & { description?: string };
export type PaletteCommand = {
  id: string;
  title: string;
  keywords?: string;
  Icon: ComponentType<{ className?: string }>;
  run(): void;
};

export type AgentContribution = AgentTraits & {
  Icon: ComponentType<{ className?: string }>;
  Settings: ComponentType<AgentSettingsProps>;
  Connect?: ComponentType<{
    state: ProvidersState;
    provider: ProviderSnapshot;
    onConnected: () => void;
  }>;
};

export type AgentSettingsProps = {
  state: ProvidersState;
  provider: ProviderSnapshot;
  update: (patch: AgentSettingsPatch) => void;
};
