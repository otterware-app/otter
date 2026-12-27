import { setBrowserUIHost } from "@otter/extension-browser/ui/host";
import { closeChatTab, openChatTab, useChats } from "@otter/extension-agents/client/chat-store";

import { FindBar, isFindKey } from "./shell/find";
import { appApi } from "./app-api";
import { features } from "./features";
import { shortcutText } from "./keybindings/keys";
import { osNames } from "./os-names";
import { searchableSetting } from "./settings/settings-catalog";

export function startBrowserUI(): void {
  setBrowserUIHost({
    enabled: features.browser,
    systemName: osNames.system,
    openSettings: () => void appApi.openSettings({ pane: "browser" }),
    shortcutText,
    FindBar,
    isFindKey,
    settingProps: searchableSetting,
    subscribeChats: useChats.subscribe,
    getChats: () => useChats.getState().conversations,
    closeChatPage: closeChatTab,
    addChatPage(chatId, { url, title, background }) {
      if (!useChats.getState().conversations.some((c) => c.id === chatId)) return "";
      const id = `page:agent:${crypto.randomUUID()}`;
      openChatTab(chatId, { kind: "page", url }, title, { id, show: !background });
      return id;
    },
  });
}
