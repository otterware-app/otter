import { useExtensionCommands } from "../../extensions/slots";
import { useMemo } from "react";
import {
  MessageSquareIcon,
  ArrowDownCircleIcon,
  MessageSquarePlusIcon,
  GlobeIcon,
  CalendarDaysIcon,
  ListChecksIcon,
  PaletteIcon,
  PlusIcon,
  RotateCwIcon,
  ScrollTextIcon,
  SettingsIcon,
  SignpostIcon,
  SquarePenIcon,
  SunMoonIcon,
} from "lucide-react";
import { AgentIcon } from "../agent-icon";
import { AccountPicture } from "@otter/extension-mail/ui/account-picture";
import { changelogUrl } from "@otter/shared/changelog";
import { openLink } from "@otter/extension-browser/ui/store";
import { tabDetail, tabLook, tabName, type MailboxTab } from "../../mailboxes";
import { PaneIcon } from "../top-bar";
import { MAILBOX_JUMP_COMMANDS, type KeybindingCommand } from "../../keybindings/commands";
import { shortcutLabelFor, useKeybindingsState } from "../../keybindings/store";
import { requestTour, startSetup } from "../../onboarding/onboarding";
import { updateNow, useUpdateState } from "../../updates";
import { requestProblemReport } from "../../support/report-problem";
import { isBlank, useChats } from "@otter/extension-agents/client/chat-store";
import { useEnabledAppModules } from "../../modules/registry";
import { features } from "../../features";
import { shortcutText } from "../../keybindings/keys";
import type { SettingsPane } from "../../app-api";
import type { PaletteGroup, PaletteItem } from "./groups";

export type CommandActions = {
  tabs: MailboxTab[];
  selectedAccountId: string | null;
  onSelectAccount: (accountId: string) => void;
  onOpenChat: (chatId: string) => void;
  onNewChat: () => void;
  onCompose: () => void;
  onOpenSettings: (pane?: SettingsPane) => void;
  onNewCustomMailbox: () => void;
  onToggleChat: () => void;
  onToggleBrowser: () => void;
  /** Absent without a calendar. */
  onToggleCalendarPanel?: () => void;
  onToggleSidebar: () => void;
  onSync: () => void;
};

const ICON = "size-4";

const MODULE_KEYWORDS: Readonly<Partial<Record<string, string>>> = {
  calendar: "events meetings schedule week month day",
  browser: "web pages tabs",
};

export function useCommands({
  tabs,
  selectedAccountId,
  onSelectAccount,
  onOpenChat,
  onNewChat,
  onCompose,
  onOpenSettings,
  onNewCustomMailbox,
  onToggleChat,
  onToggleBrowser,
  onToggleCalendarPanel,
  onToggleSidebar,
  onSync,
}: CommandActions) {
  const update = useUpdateState();
  const conversations = useChats((s) => s.conversations);

  const { resolved: keybindings } = useKeybindingsState();
  const extensionCommands = useExtensionCommands();
  const modules = useEnabledAppModules();
  return useMemo((): PaletteGroup[] => {
    const sc = (command: KeybindingCommand) => shortcutLabelFor(keybindings, command) ?? undefined;
    const jump = (i: number) => {
      const command = MAILBOX_JUMP_COMMANDS[i];
      return command ? sc(command) : undefined;
    };
    const actions: PaletteItem[] = [
      ...extensionCommands.map(({ id, title, keywords, Icon, run }) => ({
        id,
        icon: <Icon className={ICON} />,
        title,
        keywords,
        run,
      })),
      {
        id: "compose",
        icon: <SquarePenIcon className={ICON} />,
        title: "New message",
        shortcut: sc("compose.new"),
        run: onCompose,
      },
      { id: "sync", icon: <RotateCwIcon className={ICON} />, title: "Sync now", run: onSync },
      // Agents opens from its own commands below.
      ...modules.flatMap(({ id, mode, space, manifest, Icon }) =>
        space && mode !== "agent"
          ? [
              {
                id: `module:${id}`,
                icon: <Icon selected={false} className={ICON} />,
                title: `Open ${manifest.title}`,
                keywords: MODULE_KEYWORDS[id],
                run: () => onSelectAccount(space),
              },
            ]
          : [],
      ),
      {
        id: "chat",
        icon: <AgentIcon className={ICON} />,
        title: "Ask the agent",
        keywords: "chat agent assistant ai claude codex hermes openclaw varys",
        shortcut: sc("agent.toggle"),
        run: onToggleChat,
      },
      {
        id: "new-chat",
        icon: <MessageSquarePlusIcon className={ICON} />,
        title: "New chat",
        keywords: "agent workspace ai",
        shortcut: sc("agent.newChat"),
        run: onNewChat,
      },
      ...(features.browser
        ? [
            {
              id: "browser",
              icon: <GlobeIcon className={ICON} />,
              title: "Toggle browser",
              keywords: "web pages tabs",
              shortcut: sc("browser.toggle"),
              run: onToggleBrowser,
            },
          ]
        : []),
      ...(onToggleCalendarPanel
        ? [
            {
              id: "calendar-panel",
              icon: <CalendarDaysIcon className={ICON} />,
              title: "Toggle calendar",
              keywords: "upcoming events agenda timeline",
              shortcut: sc("calendar.togglePanel"),
              run: onToggleCalendarPanel,
            },
          ]
        : []),
      {
        id: "sidebar",
        icon: <PaneIcon side="left" open className={ICON} />,
        title: "Toggle sidebar",
        shortcut: sc("sidebar.toggle"),
        run: onToggleSidebar,
      },
      {
        id: "appearance",
        icon: <SunMoonIcon className={ICON} />,
        title: "Change appearance",
        keywords: "dark light system mode",
        submenu: "appearance",
      },
      {
        id: "theme",
        icon: <PaletteIcon className={ICON} />,
        title: "Change theme",
        keywords: "colors palette",
        submenu: "theme",
      },
      {
        id: "new-custom-mailbox",
        icon: <PlusIcon className={ICON} />,
        title: "New custom mailbox",
        keywords: "combined unified inbox mailboxes",
        run: onNewCustomMailbox,
      },
      {
        id: "settings",
        icon: <SettingsIcon className={ICON} />,
        title: "Settings",
        shortcut: shortcutText("mod+,"),
        run: () => onOpenSettings(),
      },
      {
        id: "report-problem",
        icon: <MessageSquareIcon className={ICON} />,
        title: "Send feedback",
        keywords: "feedback feature request bug issue support diagnostics github",
        run: requestProblemReport,
      },
      {
        id: "changelog",
        icon: <ScrollTextIcon className={ICON} />,
        title: "Changelog",
        keywords: "what's new release notes new version",
        run: () => openLink(changelogUrl()),
      },
      ...(update && update.status !== "disabled"
        ? [
            {
              id: "update",
              icon: <ArrowDownCircleIcon className={ICON} />,
              title:
                update.status === "downloaded"
                  ? `Restart to update to ${update.availableVersion}`
                  : "Update Otter",
              description: `Version ${update.currentVersion}`,
              keywords: "upgrade install restart new version check for updates",
              run: updateNow,
            },
          ]
        : []),
      {
        id: "tour",
        icon: <SignpostIcon className={ICON} />,
        title: "Take the tour",
        keywords: "help guide onboarding getting started",
        run: requestTour,
      },
      {
        id: "setup",
        icon: <ListChecksIcon className={ICON} />,
        title: "Run setup again",
        keywords: "welcome onboarding getting started",
        run: () => startSetup(),
      },
    ];

    const mailboxes: PaletteItem[] = tabs.map((tab, i) => ({
      id: `mailbox:${tab.id}`,
      icon: <AccountPicture account={tabLook(tab)} className="size-4 rounded-sm text-4xs" />,
      title: tabName(tab),
      description: tab.custom ? tabDetail(tab) : (tab.alias?.alias.address ?? tab.account.email),
      shortcut: jump(i),
      checked: selectedAccountId === tab.id,
      run: () => onSelectAccount(tab.id),
    }));

    const chatItems: PaletteItem[] = conversations
      .filter((c) => !isBlank(c))
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12)
      .map((chat) => ({
        id: `chat:${chat.id}`,
        icon: <AgentIcon className={ICON} />,
        title: chat.title,
        keywords: "chat agent",
        run: () => onOpenChat(chat.id),
      }));

    return [
      { id: "actions", label: "Actions", items: actions },
      { id: "mailboxes", label: "Mailboxes", items: mailboxes },
      { id: "chats", label: "Chats", items: chatItems },
    ];
  }, [
    modules,
    extensionCommands,
    keybindings,
    update,
    tabs,
    selectedAccountId,
    onCompose,
    onSync,
    onToggleChat,
    onToggleSidebar,
    onNewCustomMailbox,
    onOpenSettings,
    onSelectAccount,
    onOpenChat,
    onNewChat,
    onToggleBrowser,
    onToggleCalendarPanel,
    conversations,
  ]);
}
