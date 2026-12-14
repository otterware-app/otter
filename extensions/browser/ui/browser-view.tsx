import {
  ArrowLeftIcon,
  ArrowRightIcon,
  HandIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { hostOf } from "@otter/client/web-address";
import { Button, IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { Spinner } from "@otter/ui/components/spinner";
import { DropdownMenuItem, DropdownMenuSeparator } from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";

import { AddressBar } from "./address-bar";
import { usePageBookmark } from "./bookmark-controls";
import { DiagnosticsDialog } from "./diagnostics-dialog";
import { ExtensionToolbar } from "./extension-toolbar";
import { uiHost } from "./host";
import { DownloadsButton, HistoryDialog, PageMenu } from "./page-tools";
import { PermissionPrompt } from "./permission-prompt";
import { StartPage } from "./start-page";
import {
  closePageRef,
  letAgentsIn,
  navigateTab,
  takeControl,
  togglePinTab,
  type BrowserTab,
} from "./store";
import { useBrowserPage, type Webview } from "./use-browser-page";

export function faviconFor(url: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(url))}&sz=64`;
}

const PARTITION = "persist:browser";
const TOOLBAR_MIN = 384;
const PINNED_ACTION_WIDTH = 30;

export const BrowserPage = memo(function BrowserPage({
  tab,
  active,
  compact,
  toolbar,
  toolbarWidth,
}: {
  tab: BrowserTab;
  active: boolean;
  compact: boolean;
  toolbar?: HTMLDivElement | null;
  toolbarWidth?: number;
}) {
  const { view, setNode, pageId, src, history, failure, crashed, find, setFind, reloadSite } =
    useBrowserPage(tab, active);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const navigate = (url: string) => navigateTab(tab.id, url);
  const available = toolbarWidth === undefined ? undefined : toolbarWidth - (tab.control ? 120 : 0);
  const narrow = available !== undefined && available < TOOLBAR_MIN;
  const maxPinned =
    available === undefined
      ? undefined
      : Math.max(0, Math.floor((available - TOOLBAR_MIN) / PINNED_ACTION_WIDTH));
  const bookmark = usePageBookmark(tab);
  const navigation = (
    <>
      {!compact || history.back ? (
        <PageAction
          menu={narrow}
          label="Back"
          icon={<ArrowLeftIcon />}
          shortcut="mod+["
          disabled={!history.back}
          onClick={() => view?.goBack()}
        />
      ) : null}
      {!compact || history.forward ? (
        <PageAction
          menu={narrow}
          label="Forward"
          icon={<ArrowRightIcon />}
          shortcut="mod+]"
          disabled={!history.forward}
          onClick={() => view?.goForward()}
        />
      ) : null}
      {compact || narrow ? null : <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />}
      {tab.loading ? (
        <PageAction menu={narrow} label="Stop" icon={<XIcon />} onClick={() => view?.stop()} />
      ) : compact ? null : (
        <PageAction
          menu={narrow}
          label="Reload"
          icon={<RotateCwIcon />}
          shortcut="mod+r"
          disabled={!view}
          onClick={() => view?.reload()}
        />
      )}
    </>
  );
  const pageActions = toolbar ? (
    <>
      {bookmark.action ? <PageAction menu={narrow} {...bookmark.action} /> : null}
      {!tab.chatId ? (
        <PageAction
          menu={narrow}
          label={tab.pinned ? "Unpin tab" : "Pin tab"}
          active={tab.pinned}
          icon={tab.pinned ? <PinOffIcon /> : <PinIcon />}
          onClick={() => togglePinTab(tab.id)}
        />
      ) : null}
    </>
  ) : null;
  const controls = (
    <div
      className={cn(
        "flex shrink-0 items-center",
        compact ? "gap-1" : "gap-workspace",
        !toolbar && "h-10 border-b border-border/70 px-2",
      )}
      onKeyDown={(e) => {
        if (!view || pageId === null || !uiHost().isFindKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        setFind((key) => (key ?? 0) + 1);
      }}
    >
      {narrow ? null : <div className={compact ? "contents" : "toolbar-group"}>{navigation}</div>}
      <AddressBar
        compact={compact || narrow}
        url={tab.url}
        tabId={tab.id}
        onNavigate={navigate}
        onSiteDataCleared={reloadSite}
      />
      <ControlButton narrow={narrow} control={tab.control} pageId={pageId} />
      {src ? <ExtensionToolbar maxPinned={maxPinned} /> : null}
      <div className="no-drag toolbar-group">
        <DownloadsButton />
        {narrow ? null : pageActions}
        <PageMenu
          compact={compact}
          url={tab.url}
          getView={pageId !== null && view ? () => view : null}
          onFind={() => setFind((key) => (key ?? 0) + 1)}
          onHistory={() => setHistoryOpen(true)}
          onDiagnostics={() => setDiagnosticsOpen(true)}
        >
          {narrow ? (
            <>
              {navigation}
              {pageActions}
              <DropdownMenuSeparator />
            </>
          ) : null}
        </PageMenu>
      </div>
      {bookmark.editor}
      {historyOpen ? <HistoryDialog onClose={() => setHistoryOpen(false)} /> : null}
      {diagnosticsOpen ? <DiagnosticsDialog onClose={() => setDiagnosticsOpen(false)} /> : null}
    </div>
  );
  return (
    <>
      {active ? (toolbar ? createPortal(controls, toolbar) : controls) : null}
      {tab.waiting ? (
        <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border/70 bg-muted px-3">
          <Spinner className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-body text-foreground">
            {tab.waiting.text}
          </span>
          <Button size="xs" variant="ghost-muted" onClick={() => closePageRef.current(tab.id)}>
            Cancel
          </Button>
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {src ? (
          <webview
            ref={setNode}
            src={src}
            partition={PARTITION}
            // An attribute Electron reads as the page attaches; React drops a
            // boolean for it, so it's the string.
            {...({ allowpopups: "true" } as unknown as { allowpopups?: boolean })}
            className="flex min-h-0 flex-1 bg-white"
          />
        ) : (
          <StartPage onNavigate={navigate} />
        )}
        {src ? <PermissionPrompt pageId={pageId} /> : null}
        {view && pageId !== null && find !== null ? (
          <div className="absolute top-3 right-3 z-10 w-72 max-w-[calc(100%-1.5rem)]">
            <PageFind
              getView={() => view}
              focusKey={find}
              onClose={() => {
                setFind(null);
                view.focus();
              }}
            />
          </div>
        ) : null}
        {failure || crashed ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-canvas p-6 text-center">
            <TriangleAlertIcon className="mb-1 size-6 text-muted-foreground" />
            <p className="text-sm font-medium text-foreground">
              {crashed ? "This page crashed" : "This page couldn't load"}
            </p>
            {failure && !crashed ? (
              <p className="max-w-80 text-body text-muted-foreground">{failure}</p>
            ) : null}
            <Button size="sm" className="mt-2" onClick={() => view?.reload()}>
              {crashed ? "Reload" : "Try again"}
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
});

function PageAction({
  menu,
  label,
  icon,
  shortcut,
  active,
  disabled,
  onClick,
}: {
  menu: boolean;
  label: string;
  icon: ReactNode;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const hint = shortcut ? uiHost().shortcutText(shortcut) : undefined;
  if (menu)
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

/**
 * Who has the page, when an agent has been in it: its debugger still attached, or the user's
 * hold keeping agents out. Shown only then, so it says what main reports, never a guess.
 */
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

/** Find in the page, by Chromium (⌘F / Ctrl+F in a tab). */
function PageFind({
  getView,
  focusKey,
  onClose,
}: {
  getView: () => Webview;
  focusKey: number;
  onClose: () => void;
}) {
  const view = getView();
  const [query, setQuery] = useState("");
  const request = useRef<number | null>(null);
  const [found, setFound] = useState({ at: -1, total: 0 });
  useEffect(() => {
    const listener = (event: Event) => {
      const { requestId, activeMatchOrdinal, matches } = (
        event as Event & {
          result: { requestId: number; activeMatchOrdinal: number; matches: number };
        }
      ).result;
      if (requestId !== request.current) return;
      setFound({ at: activeMatchOrdinal - 1, total: matches });
    };
    view.addEventListener("found-in-page", listener);
    return () => {
      view.removeEventListener("found-in-page", listener);
      request.current = null;
      if (view.isConnected) view.stopFindInPage("keepSelection");
    };
  }, [view]);
  const { FindBar } = uiHost();
  return (
    <FindBar
      label="Find in page"
      focusKey={focusKey}
      query={query}
      onQuery={(value) => {
        setQuery(value);
        if (value) request.current = view.findInPage(value, { findNext: true });
        else {
          request.current = null;
          view.stopFindInPage("clearSelection");
          setFound({ at: -1, total: 0 });
        }
      }}
      at={found.at}
      total={found.total}
      onStep={(by) => {
        if (query) request.current = view.findInPage(query, { forward: by > 0, findNext: false });
      }}
      onClose={onClose}
    />
  );
}
