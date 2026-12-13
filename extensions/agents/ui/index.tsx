import { lazy } from "react";
import { CHATS_SPACE } from "@otter/client/places";
import type {
  UiExtension,
  ShellMainProps,
  ShellSidebarProps,
} from "@otter/otter-web/extension-kit";
import { NEW_CHAT } from "@otter/otter-web/extension-kit/shell/spaces";
import { manifest } from "../manifest";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { ChatWorkspace } from "./chat-workspace";
import { SCHEDULED_TASKS } from "./scheduled/navigation";
import { ScheduledTasksView } from "./scheduled/scheduled-tasks";
import { AgentSidebar } from "./sidebar/agent-sidebar";

function AgentsMain({
  location,
  item,
  go,
  titleLeading,
  titleTrailing,
  closeTabs,
  chatInputRef,
  browser,
  onNavigate,
}: ShellMainProps) {
  if (location === NEW_CHAT) return null;
  const selectChat = (id: string) => go({ location: id }, true);
  const titles = { titleLeading, titleTrailing };
  if (location === SCHEDULED_TASKS)
    return (
      <ScheduledTasksView
        taskKey={item}
        onOpenTask={(key) => go({ item: key })}
        onSelectChat={selectChat}
        {...titles}
      />
    );
  return (
    <ChatWorkspace
      chatId={location}
      inputRef={chatInputRef}
      closeTabRef={closeTabs.workspace}
      panelRef={browser.chatPanelRef}
      onPanelOpen={browser.setChatPanelOpen}
      onNavigate={onNavigate}
      onSelectChat={selectChat}
      onOpenTask={(key) => go({ location: SCHEDULED_TASKS, item: key })}
      {...titles}
    />
  );
}

export default {
  manifest,
  modules: [
    {
      id: "agents",
      mode: "agent",
      Settings: lazy(() => import("./settings/pane").then((m) => ({ default: m.AgentsPane }))),
      space: { kind: "chats", id: CHATS_SPACE },
      open: ({ resumeChats }) => resumeChats(),
      Icon: AgentIcon,
      Sidebar: ({ location, onSelectChat, onNewChat }: ShellSidebarProps) => (
        <AgentSidebar chatId={location} onSelect={onSelectChat} onNewChat={onNewChat} />
      ),
      Main: AgentsMain,
    },
  ],
} satisfies UiExtension;
