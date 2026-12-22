import { useEffect, useRef, useState } from "react";
import { listen } from "@otter/client/bridge";
import { useHandlers } from "@otter/client/use-latest";
import { ALL_MAIL_LABEL_ID, ARCHIVE_LABEL_ID } from "@otter/extension-mail/client/label-names";
import { capabilitiesOf } from "@otter/extension-mail/client/capabilities";
import { appApi } from "../app-api";
import { useCommandHandlers, useCommandScope } from "../keybindings/dispatch";
import { MAILBOX_JUMP_COMMANDS, type CommandScope } from "../keybindings/commands";
import type { AppMode } from "../shell/spaces";
import type { HomeAgent } from "./use-agent";
import type { MailWorkspace } from "./use-mail-workspace";
import type { HomePanels } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

export function useWindowClose({
  agentPanelShown,
  closeChat,
}: Pick<HomeAgent, "agentPanelShown" | "closeChat">) {
  const browser = useRef<(() => boolean) | null>(null);
  const browserModule = useRef<(() => boolean) | null>(null);
  const workspace = useRef<(() => boolean) | null>(null);
  const { closeWindow } = useHandlers({
    closeWindow() {
      if (browserModule.current?.() || browser.current?.() || workspace.current?.()) return;
      if (agentPanelShown) closeChat();
      else void appApi.closeMainWindow();
    },
  });
  useEffect(() => listen("window:closeRequest", closeWindow), [closeWindow]);
  return { browser, browserModule, workspace };
}

const MODULE_SCOPES: Partial<Record<AppMode, CommandScope>> = {
  mail: "mail",
  calendar: "calendar",
  agent: "agents",
  "workspace:drive": "drive",
};

export type CloseTabs = ReturnType<typeof useWindowClose>;

export function useHomeCommands({
  routes,
  agent,
  panels,
  mail,
  mode,
  mainHidden,
}: {
  routes: HomeRoutes;
  agent: HomeAgent;
  panels: HomePanels;
  mail: MailWorkspace;
  mode: AppMode;
  /** The browser covers what the main pane shows. */
  mainHidden: boolean;
}) {
  const closeTabs = useWindowClose(agent);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const {
    settings: { settingsRoute },
    compose: { composeOpen, openCompose },
  } = routes;
  const {
    selectedMessageId,
    mailboxes,
    links: { handleSelectAccount, goTo },
    commands: { closeMessage },
    openSearch,
  } = mail;
  const { toggleSidebar, toggleCalendarPanel } = panels;
  const moduleScope = composeOpen || mainHidden ? null : (MODULE_SCOPES[mode] ?? null);
  useCommandScope(settingsRoute ? "settings" : moduleScope);
  useCommandScope(selectedMessageId !== null ? "mail.message" : null);
  const jumpToMailbox = (index: number) => {
    const tab = mailboxes.tabs[index];
    if (!tab) return false;
    handleSelectAccount(tab.id);
  };
  useCommandHandlers({
    "commandPalette.toggle": () => setPaletteOpen((o) => !o),
    "sidebar.toggle": () => toggleSidebar(),
    "calendar.togglePanel": () => toggleCalendarPanel(),
    "search.focus": () => openSearch(),
    "compose.new": () => openCompose(),
    "go.inbox": () => goTo("INBOX"),
    "go.sent": () => goTo("SENT"),
    "go.starred": () => goTo("STARRED"),
    "go.drafts": () => goTo("DRAFT"),
    "go.allMail": () =>
      goTo((account) =>
        capabilitiesOf(account).archiveFolder ? ARCHIVE_LABEL_ID : ALL_MAIL_LABEL_ID,
      ),
    "message.close": () => closeMessage(),
    ...Object.fromEntries(
      MAILBOX_JUMP_COMMANDS.map((command, i) => [command, () => jumpToMailbox(i)]),
    ),
  });
  return { paletteOpen, setPaletteOpen, closeTabs };
}
