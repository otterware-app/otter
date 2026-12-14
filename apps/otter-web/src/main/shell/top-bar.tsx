import type { ReactNode } from "react";
import { AgentButton } from "@otter/extension-agents/ui/agent-button";
import { useRouter } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { CalendarDaysIcon, ChevronLeftIcon, ChevronRightIcon, HistoryIcon } from "lucide-react";
import { useQueries } from "@tanstack/react-query";
import { customFolderRules } from "@otter/extension-mail/client/custom-mailboxes";
import { mailApi } from "@otter/extension-mail/client/api";
import {
  queryKeys,
  useAllAccountLabels,
  useCombinedCounts,
} from "@otter/extension-mail/client/hooks";
import type { MailAccount, MailLabel } from "@otter/extension-mail/client/types";
import { tabDetail, tabLook, tabName, type MailboxTab } from "../mailboxes";
import type { KeybindingCommand } from "../keybindings/commands";
import { ShortcutText, shortcutLabelFor, useKeybindingsState } from "../keybindings/store";
import { features } from "../features";
import { canStepHistory } from "../history-steps";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@otter/ui/components/dropdown-menu";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

function HistoryControls({ compact }: { compact: boolean }) {
  const { history } = useRouter();
  const where = useSyncExternalStore(
    history.subscribe,
    () =>
      `${canStepHistory(history, "back") ? "back" : ""} ${canStepHistory(history, "forward") ? "forward" : ""}`,
  );
  if (!features.historyButtons) return null;
  if (compact) {
    return (
      <DropdownMenu>
        <HintTooltip label="Otter history" side="bottom">
          <DropdownMenuTrigger
            render={<IconButton label="Otter history" className="no-drag pointer-events-auto" />}
          >
            <HistoryIcon className="size-4" />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent>
          <DropdownMenuItem
            icon={<ChevronLeftIcon />}
            disabled={!where.includes("back")}
            onClick={() => history.back()}
          >
            Back in Otter
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<ChevronRightIcon />}
            disabled={!where.includes("forward")}
            onClick={() => history.forward()}
          >
            Forward in Otter
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <div className="flex items-center gap-1">
      <HintTooltip label="Back">
        <IconButton
          label="Back"
          className="no-drag pointer-events-auto"
          disabled={!where.includes("back")}
          onClick={() => history.back()}
        >
          <ChevronLeftIcon className="size-4" />
        </IconButton>
      </HintTooltip>
      <HintTooltip label="Forward">
        <IconButton
          label="Forward"
          className="no-drag pointer-events-auto"
          disabled={!where.includes("forward")}
          onClick={() => history.forward()}
        >
          <ChevronRightIcon className="size-4" />
        </IconButton>
      </HintTooltip>
    </div>
  );
}

export function PaneIcon({
  side,
  open,
  className,
}: {
  side: "left" | "right";
  open: boolean;
  className?: string;
}) {
  const x = side === "left" ? 8 : 16;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <rect x="3" y="4" width="18" height="16" rx="4" />
      {open ? (
        <rect
          x={x - 1.5}
          y="7.5"
          width="3"
          height="9"
          rx="1"
          fill="currentColor"
          strokeWidth="1.5"
        />
      ) : (
        <path d={`M${x} 8v8`} strokeWidth="1.5" />
      )}
    </svg>
  );
}

export function SidebarControl({
  sidebarOpen,
  historyAtSidebarEdge,
  compactHistory,
  onToggleSidebar,
  onHover,
}: {
  sidebarOpen: boolean;
  /** Not in full view, whose tabs fill the title bar. */
  historyAtSidebarEdge: boolean;
  compactHistory: boolean;
  onToggleSidebar: () => void;
  onHover?: (inside: boolean) => void;
}) {
  return (
    <div className="pointer-events-none fixed left-(--workspace-controls-left) top-0 z-40 flex h-(--workspace-topbar-height) items-center gap-1">
      <div className={compactHistory ? "toolbar-group" : "contents"}>
        <HintTooltip
          label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          hint={<ShortcutText command="sidebar.toggle" />}
        >
          <IconButton
            label="Toggle sidebar"
            className="no-drag pointer-events-auto"
            onClick={onToggleSidebar}
            onMouseEnter={onHover ? () => onHover(true) : undefined}
            onMouseLeave={onHover ? () => onHover(false) : undefined}
          >
            <PaneIcon side="left" open={sidebarOpen} className="size-4" />
          </IconButton>
        </HintTooltip>
        {/* At the open sidebar's right edge (ChatGPT's), else after the toggle. */}
        <div
          className={cn(
            !compactHistory &&
              historyAtSidebarEdge &&
              "fixed top-0 left-[calc(var(--workspace-rail-width)+var(--workspace-frame-inset)+var(--workspace-sidebar-width)-var(--workspace-history-controls-width)-0.5rem)] flex h-(--workspace-topbar-height) items-center",
          )}
        >
          <HistoryControls compact={compactHistory} />
        </div>
      </div>
    </div>
  );
}

export type PanelToggle = { open: boolean; onToggle: () => void };

const PANEL_TOGGLE = "no-drag pointer-events-auto";

export function PanelControls({
  calendar,
  agent,
  chatPanel,
}: {
  calendar?: PanelToggle;
  agent?: PanelToggle;
  chatPanel?: PanelToggle;
}) {
  return (
    <div className="pointer-events-none fixed right-(--workspace-controls-right) top-0 z-40 flex h-(--workspace-topbar-height) items-center gap-1">
      {calendar || agent ? (
        <div className="toolbar-group">
          {calendar ? (
            <HintTooltip
              label={calendar.open ? "Hide calendar" : "Show calendar"}
              hint={<ShortcutText command="calendar.togglePanel" />}
              side="bottom"
            >
              <IconButton
                label="Toggle calendar"
                active={calendar.open}
                aria-pressed={calendar.open}
                className={PANEL_TOGGLE}
                onClick={calendar.onToggle}
              >
                <CalendarDaysIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : null}
          {agent ? <AgentButton {...agent} className={PANEL_TOGGLE} /> : null}
        </div>
      ) : null}
      {chatPanel ? (
        <HintTooltip
          label={chatPanel.open ? "Hide panel" : "Show panel"}
          hint={<ShortcutText command="browser.toggle" />}
          side="bottom"
        >
          <IconButton
            label="Toggle panel"
            className="no-drag pointer-events-auto"
            onClick={chatPanel.onToggle}
          >
            <PaneIcon side="right" open={chatPanel.open} className="size-4" />
          </IconButton>
        </HintTooltip>
      ) : null}
    </div>
  );
}

/** Room under the pinned panel toggles, in the rightmost pane's title bar; `--workspace-panel-controls` is how many there are. */
export function PanelControlSlot() {
  return (
    <span
      aria-hidden
      className="w-[calc(var(--workspace-panel-controls,1)*(var(--workspace-titlebar-control-size)+0.25rem)-0.25rem+var(--workspace-panel-extra,0px)+var(--workspace-window-controls-width))] shrink-0"
    />
  );
}

export function TitlebarInset() {
  return (
    <span
      aria-hidden
      className={cn(
        "shrink-0 [[data-under-tabs]_&]:hidden",
        features.historyButtons
          ? "w-[max(0px,calc(var(--workspace-titlebar-content-left)+var(--workspace-history-controls-width)-1rem-var(--workspace-rail-width)-var(--workspace-frame-inset)))]"
          : "w-[max(0px,calc(var(--workspace-titlebar-content-left)-1rem-var(--workspace-rail-width)-var(--workspace-frame-inset)))]",
      )}
    />
  );
}

export function WindowTitle({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center pl-(--workspace-titlebar-content-left) pr-3 web:pl-6",
        className,
      )}
    >
      {/* Wordmark in T3 Code's style: brand word, then the product muted. */}
      <span className="inline-flex min-w-0 select-none items-baseline gap-1 whitespace-nowrap text-sm font-medium tracking-tight">
        <span className="text-foreground">Otter</span>
        <span className="truncate text-muted-foreground">Mail</span>
      </span>
    </div>
  );
}

export function SidebarTitle() {
  return <div className="drag-region h-(--workspace-topbar-height) shrink-0 web:hidden" />;
}

export type MailboxOption = {
  id: string;
  account: MailAccount;
  name: string;
  /** An alias mailbox's ("in iCloud") or a custom one's ("3 mailboxes"). */
  detail?: string;
  shortcut: string;
};

export function useMailboxOptions(tabs: MailboxTab[]): MailboxOption[] {
  const { resolved: keybindings } = useKeybindingsState();
  const jump = (digit: number) =>
    shortcutLabelFor(keybindings, `mailbox.jump.${digit}` as KeybindingCommand) ?? "";
  return tabs.map((tab, i) => ({
    id: tab.id,
    account: tabLook(tab),
    name: tabName(tab),
    detail: tabDetail(tab),
    shortcut: jump(i + 1),
  }));
}

/** Each tab's unread mail in its Inbox, by tab id. */
export function useInboxUnread(tabs: MailboxTab[]) {
  const inbox = (labels: MailLabel[]) => labels.find((l) => l.id === "INBOX")?.unread ?? 0;
  const accounts = tabs.flatMap((tab) => (tab.account && !tab.alias ? [tab.account] : []));
  const aliases = tabs.flatMap((tab) => (tab.alias ? [tab.alias] : []));
  const customs = tabs.flatMap((tab) => (tab.custom ? [tab] : []));
  const customCounts = useCombinedCounts(
    customs.map((tab) => customFolderRules(tab.members, "INBOX")),
  );
  const aliasLabels = useQueries({
    queries: aliases.map((alias) => ({
      queryKey: queryKeys.aliasLabels(alias.parent.id, alias.id),
      queryFn: () => mailApi.listLabels(alias.parent.id, alias.id),
      staleTime: 30_000,
    })),
  });
  return Object.fromEntries([
    ...useAllAccountLabels(accounts.map((a) => a.id)).map(({ accountId, labels }) => [
      accountId,
      inbox(labels),
    ]),
    ...aliases.map((alias, i) => [alias.id, inbox(aliasLabels[i]?.data ?? [])]),
    ...customs.map((tab, i) => [tab.id, customCounts[i]?.unread ?? 0]),
  ]) as Record<string, number>;
}

export function TitleTrailing({ showPanelToggle }: { showPanelToggle: boolean }) {
  return <>{showPanelToggle ? <PanelControlSlot /> : null}</>;
}

export function TitleControls({
  leading,
  syncing,
  syncLabel,
  showPanelToggle,
}: {
  leading?: ReactNode;
  syncing: boolean;
  syncLabel: string;
  showPanelToggle: boolean;
}) {
  return (
    <div
      data-toolbar=""
      className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 px-4"
    >
      {leading}
      {syncing ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="size-1.5 shrink-0 rounded-full bg-primary animate-status-pulse"
            aria-hidden
          />
          <span className="max-w-64 truncate text-xs text-muted-foreground">{syncLabel}</span>
        </div>
      ) : null}
      <span className="min-w-0 flex-1" />
      <TitleTrailing showPanelToggle={showPanelToggle} />
    </div>
  );
}
