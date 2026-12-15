import { memo, useState, type ReactNode } from "react";
import { LayoutGridIcon, SettingsIcon } from "lucide-react";
import { useChats } from "@otter/extension-agents/client/chat-store";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { SignInCards, SyncButton } from "@otter/extension-mail/ui/sync-health";
import { SidebarRail, SidebarRailButton } from "@otter/ui/components/sidebar";
import { cn } from "@otter/ui/lib/utils";
import type { SettingsPane } from "../app-api";
import type { ShellSidebarProps } from "../extensions/types";
import { MODE_JUMP_COMMANDS } from "../keybindings/commands";
import { shortcutText } from "../keybindings/keys";
import { ShortcutText } from "../keybindings/store";
import { railLayout } from "../modules/directory";
import { ModuleMark, ModuleMenu } from "../modules/more-modules";
import { moveRailModule, useRailModules } from "../modules/rail";
import type { AppModule } from "../modules/types";
import { PLACE } from "../place-menu";
import { UpdateButton, usePendingUpdate } from "../updates";
import { UsageCard } from "../usage-card";
import {
  type NavigationStyle,
  SHOW_MODULE_INDICATORS,
  useInterfaceToggle,
} from "../theme/interface-settings";
import type { AppMode } from "./spaces";
import { useInboxUnread, useMailboxOptions } from "./top-bar";

type SidebarProps = Omit<ShellSidebarProps, "options" | "mailbox" | "location"> & {
  accounts: MailAccount[];
  mode: AppMode;
  active?: AppModule;
  labelId: string;
  footer?: ReactNode;
};

function AppSidebarView({ accounts, mode, active, labelId, footer, ...props }: SidebarProps) {
  const { tabs, spaceId, go, item } = props;
  const options = useMailboxOptions(tabs);
  const isMailbox = (id: string | null) => options.some((option) => option.id === id);
  const [lastMailbox, setLastMailbox] = useState<string | null>(null);
  if (isMailbox(spaceId) && spaceId !== lastMailbox) setLastMailbox(spaceId);
  const mailbox = isMailbox(spaceId)
    ? spaceId
    : isMailbox(lastMailbox)
      ? lastMailbox
      : (options[0]?.id ?? null);
  const spaceTab = tabs.find((tab) => tab.id === spaceId);
  const healthIds = spaceTab
    ? spaceTab.custom
      ? [...new Set(spaceTab.members.map((m) => m.account.id))]
      : [spaceTab.account.id]
    : accounts.map((a) => a.id);
  const Sidebar = active?.shell?.Sidebar;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {active?.workspace ? (
        <active.workspace.Sidebar key={active.id} location={labelId} item={item} go={go} />
      ) : Sidebar ? (
        <Sidebar {...props} location={labelId} options={options} mailbox={mailbox} />
      ) : null}
      <div className="mx-(--sidebar-content-inset) mb-(--workspace-gap) flex shrink-0 flex-col gap-workspace empty:hidden">
        <SignInCards accountIds={healthIds} />
        <UsageCard />
        {mode === "mail" || footer ? (
          <div className="flex h-(--workspace-rail-size) items-center">
            {footer}
            {mode === "mail" && (
              <div className="toolbar-group ms-auto h-full empty:hidden">
                <SyncButton accountIds={healthIds} />
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PendingUpdate() {
  const update = usePendingUpdate();
  return update ? <UpdateButton state={update} /> : null;
}
function SettingsButton({ selected, onOpen }: { selected: boolean; onOpen: () => void }) {
  return (
    <div className="toolbar-group">
      <SidebarRailButton
        label="Settings"
        hint={shortcutText("mod+,")}
        icon={<SettingsIcon />}
        selected={selected}
        onClick={onOpen}
        {...PLACE}
      />
    </div>
  );
}
export function MenuFooter({ selected, onOpen }: { selected: boolean; onOpen: () => void }) {
  if (selected) return <PendingUpdate />;
  return (
    <div className="no-drag flex items-center gap-1" data-module-footer="">
      <SettingsButton selected={selected} onOpen={onOpen} />
      <PendingUpdate />
    </div>
  );
}

export function ModuleNavigation({
  navigation,
  workspaceName,
  compact,
  mode,
  accounts,
  settingsPane,
  onMode,
  onOpenSettings,
}: {
  navigation: NavigationStyle;
  workspaceName?: string;
  compact: boolean;
  mode: AppMode;
  accounts: MailAccount[];
  settingsPane?: SettingsPane;
  onMode: (mode: AppMode) => void;
  onOpenSettings: (pane?: "modules") => void;
}) {
  const showIndicators = useInterfaceToggle(SHOW_MODULE_INDICATORS);
  const unread = Object.values(
    useInboxUnread(showIndicators ? accounts.map((account) => ({ id: account.id, account })) : []),
  ).some((n) => n > 0);
  const agentDot = useChats((s): boolean | "attention" =>
    !showIndicators
      ? false
      : s.approvals.length > 0 || s.questions.length > 0
        ? "attention"
        : s.unseen.size > 0,
  );
  const dots: Partial<Record<AppMode, boolean | "attention">> | undefined = showIndicators
    ? { mail: unread, agent: agentDot }
    : undefined;
  const modules = useRailModules();

  const shortcut = (module: AppModule) => {
    const command = MODE_JUMP_COMMANDS[modules.indexOf(module)];
    return command ? <ShortcutText command={command} /> : undefined;
  };
  const menu = navigation === "menu";
  const { buttons, more } = railLayout(modules, mode);
  const picker = (
    <ModuleMenu
      modules={modules}
      overflow={menu ? undefined : more}
      workspaceName={workspaceName}
      active={settingsPane ? null : mode}
      shortcut={shortcut}
      dots={dots}
      onSelect={onMode}
      onManage={() => onOpenSettings("modules")}
    />
  );
  if (menu) return picker;
  return (
    <SidebarRail
      tour="modes"
      className={cn(
        "flex-1 pl-(--workspace-gap) pb-(--workspace-gap)",
        compact ? "pt-1 [&_button]:size-8" : "pt-0.5",
      )}
      itemProps={PLACE}
      selectedId={settingsPane ? null : mode}
      onSelect={(id) => onMode(id as AppMode)}
      onMove={(id, target, after) => moveRailModule(modules, id, target, after)}
      items={buttons.map((m) => ({
        id: m.mode,
        label: m.manifest.title,
        icon: <ModuleMark module={m} selected={!settingsPane && m.mode === mode} />,
        hint: shortcut(m),
        dot: dots?.[m.mode],
      }))}
      footer={
        <>
          <PendingUpdate />
          <div className="toolbar-group">
            <SidebarRailButton
              label="Modules"
              icon={<LayoutGridIcon />}
              selected={settingsPane === "modules"}
              onClick={() => onOpenSettings("modules")}
              {...PLACE}
            />
          </div>
          <SettingsButton
            selected={!!settingsPane && settingsPane !== "modules"}
            onOpen={() => onOpenSettings()}
          />
        </>
      }
    >
      {more.length ? picker : null}
    </SidebarRail>
  );
}

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const AppSidebar = memo(AppSidebarView);
