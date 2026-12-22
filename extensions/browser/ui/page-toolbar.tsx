import {
  ArrowLeftIcon,
  ArrowRightIcon,
  HandIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Button, IconButton } from "@otter/ui/components/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { AddressBar } from "./address-bar";
import { usePageBookmark } from "./bookmark-controls";
import { DiagnosticsDialog } from "./diagnostics-dialog";
import { ExtensionToolbar } from "./extension-toolbar";
import { uiHost } from "./host";
import { DownloadsButton, HistoryDialog, PageMenu } from "./page-tools";
import { letAgentsIn, navigateTab, takeControl, togglePinTab, type BrowserTab } from "./store";
import type { BrowserPageState } from "./use-browser-page";

const TOOLBAR_MIN = 384;
const CONTROL_BUTTON_WIDTH = 120;
const PINNED_ACTION_WIDTH = 30;

function toolbarRoom(width: number | undefined, showsControl: boolean) {
  if (width === undefined) return { narrow: false, maxPinned: undefined };
  const spare = width - TOOLBAR_MIN - (showsControl ? CONTROL_BUTTON_WIDTH : 0);
  return { narrow: spare < 0, maxPinned: Math.max(0, Math.floor(spare / PINNED_ACTION_WIDTH)) };
}

export function PageToolbar({
  tab,
  page,
  active,
  compact,
  toolbar,
  toolbarWidth,
}: {
  tab: BrowserTab;
  page: BrowserPageState;
  active: boolean;
  compact: boolean;
  toolbar?: HTMLDivElement | null;
  toolbarWidth?: number;
}) {
  const [dialog, setDialog] = useState<PageDialogName | null>(null);
  const bookmark = usePageBookmark(tab);
  if (!active) return null;

  const { narrow, maxPinned } = toolbarRoom(toolbarWidth, Boolean(tab.control));
  const navigation = (
    <PageNavigation page={page} loading={tab.loading} compact={compact} inMenu={narrow} />
  );
  const actions = toolbar ? (
    <>
      {bookmark.action ? <PageAction inMenu={narrow} {...bookmark.action} /> : null}
      <PinAction tab={tab} inMenu={narrow} />
    </>
  ) : null;
  return (
    <ToolbarFrame
      toolbar={toolbar}
      compact={compact}
      onKeyDown={(e) => {
        if (!page.getAttachedView || !uiHost().isFindKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        page.openFind();
      }}
    >
      {narrow ? null : <div className={compact ? "contents" : "toolbar-group"}>{navigation}</div>}
      <AddressBar
        compact={compact || narrow}
        url={tab.url}
        tabId={tab.id}
        onNavigate={(url) => navigateTab(tab.id, url)}
        onSiteDataCleared={page.reloadSite}
      />
      <ControlButton narrow={narrow} control={tab.control} pageId={page.pageId} />
      {page.src ? <ExtensionToolbar maxPinned={maxPinned} /> : null}
      <div className="no-drag toolbar-group">
        <DownloadsButton />
        {narrow ? null : actions}
        <PageMenu
          compact={compact}
          url={tab.url}
          getView={page.getAttachedView}
          onFind={page.openFind}
          onHistory={() => setDialog("history")}
          onDiagnostics={() => setDialog("diagnostics")}
        >
          {narrow ? (
            <>
              {navigation}
              {actions}
              <DropdownMenuSeparator />
            </>
          ) : null}
        </PageMenu>
      </div>
      {bookmark.editor}
      <PageDialog name={dialog} onClose={() => setDialog(null)} />
    </ToolbarFrame>
  );
}

function ToolbarFrame({
  toolbar,
  compact,
  onKeyDown,
  children,
}: {
  toolbar?: HTMLDivElement | null;
  compact: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  children: ReactNode;
}) {
  const frame = (
    <div
      className={cn(
        "flex shrink-0 items-center",
        compact ? "gap-1" : "gap-workspace",
        !toolbar && "h-10 border-b border-border/70 px-2",
      )}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
  return toolbar ? createPortal(frame, toolbar) : frame;
}

type PageDialogName = "history" | "diagnostics";

function PageDialog({ name, onClose }: { name: PageDialogName | null; onClose: () => void }) {
  if (name === "history") return <HistoryDialog onClose={onClose} />;
  if (name === "diagnostics") return <DiagnosticsDialog onClose={onClose} />;
  return null;
}

function PageNavigation({
  page: { getView, history },
  loading,
  compact,
  inMenu,
}: {
  page: BrowserPageState;
  loading: boolean;
  compact: boolean;
  inMenu: boolean;
}) {
  return (
    <>
      {!compact || history.back ? (
        <PageAction
          inMenu={inMenu}
          label="Back"
          icon={<ArrowLeftIcon />}
          shortcut="mod+["
          disabled={!history.back}
          onClick={() => getView()?.goBack()}
        />
      ) : null}
      {!compact || history.forward ? (
        <PageAction
          inMenu={inMenu}
          label="Forward"
          icon={<ArrowRightIcon />}
          shortcut="mod+]"
          disabled={!history.forward}
          onClick={() => getView()?.goForward()}
        />
      ) : null}
      {compact || inMenu ? null : <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />}
      {loading ? (
        <PageAction
          inMenu={inMenu}
          label="Stop"
          icon={<XIcon />}
          onClick={() => getView()?.stop()}
        />
      ) : compact ? null : (
        <PageAction
          inMenu={inMenu}
          label="Reload"
          icon={<RotateCwIcon />}
          shortcut="mod+r"
          disabled={!getView()}
          onClick={() => getView()?.reload()}
        />
      )}
    </>
  );
}

function PinAction({ tab, inMenu }: { tab: BrowserTab; inMenu: boolean }) {
  if (tab.chatId) return null;
  return (
    <PageAction
      inMenu={inMenu}
      label={tab.pinned ? "Unpin tab" : "Pin tab"}
      active={tab.pinned}
      icon={tab.pinned ? <PinOffIcon /> : <PinIcon />}
      onClick={() => togglePinTab(tab.id)}
    />
  );
}

function PageAction({
  inMenu,
  label,
  icon,
  shortcut,
  active,
  disabled,
  onClick,
}: {
  inMenu: boolean;
  label: string;
  icon: ReactNode;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const hint = shortcut ? uiHost().shortcutText(shortcut) : undefined;
  if (inMenu)
    return (
      <DropdownMenuItem icon={icon} accelerator={hint} disabled={disabled} onClick={onClick}>
        {label}
      </DropdownMenuItem>
    );
  return (
    <HintTooltip label={label} hint={hint} side="bottom">
      <IconButton
        label={label}
        className="rounded-pill"
        active={active}
        disabled={disabled}
        onClick={onClick}
      >
        {icon}
      </IconButton>
    </HintTooltip>
  );
}

function ControlButton({
  narrow,
  control,
  pageId,
}: {
  narrow: boolean;
  control: BrowserTab["control"];
  pageId: number | null;
}) {
  if (!control || pageId === null) return null;
  const agent = control === "agent";
  return (
    <HintTooltip
      label={
        agent
          ? "An agent is connected to this page. Take control to disconnect it."
          : "Agents can't use this page while you have control."
      }
      side="bottom"
    >
      <Button
        size="xs"
        variant={agent ? "outline" : "ghost-muted"}
        aria-label={agent ? "Take control" : "Let agents in"}
        className={cn("shrink-0 rounded-pill", narrow && "size-7 p-0")}
        onClick={() => (agent ? takeControl(pageId) : letAgentsIn(pageId))}
      >
        <HandIcon className="size-3.5" />
        {narrow ? null : agent ? "Take control" : "Let agents in"}
      </Button>
    </HintTooltip>
  );
}
