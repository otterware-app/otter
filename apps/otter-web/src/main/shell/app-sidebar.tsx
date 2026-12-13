import { memo, useState } from "react";
import { SettingsIcon } from "lucide-react";
import { useLab } from "@otter/client/flags";
import { useChats } from "@otter/extension-agents/client/chat-store";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { SignInCards, SyncButton } from "@otter/extension-mail/ui/sync-health";
import { SidebarRail, SidebarRailButton } from "@otter/ui/components/sidebar";
import { cn } from "@otter/ui/lib/utils";
import type { ShellSidebarProps } from "../extensions/types";
import { MODE_JUMP_COMMANDS } from "../keybindings/commands";
import { shortcutText } from "../keybindings/keys";
import { ShortcutText } from "../keybindings/store";
import { railLayout } from "../modules/directory";
import { ModuleMark, MoreModules } from "../modules/more-modules";
import { moveRailModule, useRailModules } from "../modules/rail";
import type { AppModule } from "../modules/types";
import { PLACE } from "../place-menu";
import { UpdateButton } from "../updates";
import { UsageCard } from "../usage-card";
import type { AppMode } from "./spaces";
import { useInboxUnread, useMailboxOptions } from "./top-bar";

type SidebarProps = Omit<ShellSidebarProps, "options" | "mailbox" | "location"> & {
  accounts: MailAccount[];
  mode: AppMode;
  active?: AppModule;
  labelId: string;
};

function AppSidebarView({ accounts, mode, active, labelId, ...props }: SidebarProps) {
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
      <SignInCards accountIds={healthIds} />
      <UsageCard />
      {mode === "mail" ? (
        <div className="flex shrink-0 items-center gap-0.5 px-(--sidebar-content-inset) pb-(--sidebar-content-inset)">
          <SyncButton accountIds={healthIds} />
        </div>
      ) : null}
    </div>
  );
}

/** The modules down the window's left edge, with an update and Settings at its foot. */
export function ModuleRail({
  mode,
  accounts,
  settingsOpen,
  onMode,
  onOpenSettings,
}: {
  mode: AppMode;
  accounts: MailAccount[];
  settingsOpen: boolean;
  onMode: (mode: AppMode) => void;
  onOpenSettings: (pane?: "modules") => void;
}) {
  const unread = Object.values(
    useInboxUnread(accounts.map((account) => ({ id: account.id, account }))),
  ).some((n) => n > 0);
  const agentDot = useChats((s): boolean | "attention" =>
    s.approvals.length > 0 || s.questions.length > 0 ? "attention" : s.unseen.size > 0,
  );
  const dots: Partial<Record<AppMode, boolean | "attention">> = { mail: unread, agent: agentDot };
  const modules = useRailModules();
  const { buttons, more } = railLayout(modules, mode);
  const compact = useLab("sidebar:compact-rail");
  const shortcut = (module: AppModule) => {
    const command = MODE_JUMP_COMMANDS[modules.indexOf(module)];
    return command ? <ShortcutText command={command} /> : undefined;
  };
  return (
    <SidebarRail
      tour="modes"
      className={cn(
        "relative flex-1 pb-(--sidebar-content-inset) after:pointer-events-none after:absolute after:top-0 after:right-0 after:bottom-(--sidebar-content-inset) after:w-px after:bg-sidebar-line",
        compact && "gap-0.5 [&_button]:size-8 [&_button]:rounded-lg [&>div]:gap-0.5",
      )}
      itemProps={PLACE}
      selectedId={settingsOpen ? null : mode}
      onSelect={(id) => onMode(id as AppMode)}
      onMove={(id, target, after) => moveRailModule(modules, id, target, after)}
      items={buttons.map((m) => ({
        id: m.mode,
        label: m.manifest.title,
        icon: <ModuleMark module={m} selected={!settingsOpen && m.mode === mode} />,
        hint: shortcut(m),
        dot: dots[m.mode] ?? false,
      }))}
      footer={
        <>
          <UpdateButton />
          <SidebarRailButton
            label="Settings"
            hint={shortcutText("mod+,")}
            icon={<SettingsIcon />}
            selected={settingsOpen}
            onClick={() => onOpenSettings()}
            {...PLACE}
          />
        </>
      }
    >
      {more.length ? (
        <MoreModules
          modules={modules}
          more={more}
          active={settingsOpen ? null : mode}
          shortcut={shortcut}
          dots={dots}
          onSelect={onMode}
          onManage={() => onOpenSettings("modules")}
        />
      ) : null}
    </SidebarRail>
  );
}

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const AppSidebar = memo(AppSidebarView);
