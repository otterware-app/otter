import {
  ArrowLeftIcon,
  ArrowRightIcon,
  GlobeIcon,
  HandIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { hostOf } from "@otter/client/web-address";
import { Button, IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { Spinner } from "@otter/ui/components/spinner";
import { HintTooltip } from "@otter/ui/components/tooltip";

import { AddressBar } from "./address-bar";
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
  useBrowser,
  type BrowserTab,
} from "./store";
import { useBrowserPage, type Webview } from "./use-browser-page";

export function faviconFor(url: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(url))}&sz=64`;
}

const PARTITION = "persist:browser";

export function BrowserTabIcon({
  tab,
  className = "size-3.5",
}: {
  tab: { favicon?: string | null; loading?: boolean };
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (tab.loading) return <Spinner className="size-3.5 text-current" />;
  if (tab.favicon && failed !== tab.favicon) {
    return (
      <img
        src={tab.favicon}
        alt=""
        draggable={false}
        className={className}
        onError={() => setFailed(tab.favicon ?? null)}
      />
    );
  }
  return <GlobeIcon className={className} />;
}

export const BrowserPage = memo(function BrowserPage({
  tab,
  active,
  compact,
}: {
  tab: BrowserTab;
  active: boolean;
  compact: boolean;
}) {
  const { view, setNode, pageId, src, history, failure, crashed, find, setFind, reloadSite } =
    useBrowserPage(tab, active);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const addressRequest = useBrowser((s) =>
    s.addressFocus?.tabId === tab.id ? s.addressFocus.seq : 0,
  );
  const navigate = (url: string) => navigateTab(tab.id, url);
  return (
    <>
      <div
        className={cn(
          "flex shrink-0 items-center border-b border-border/70",
          compact ? "h-10 gap-1 px-2" : "h-12 gap-2 px-3",
        )}
        onKeyDown={(e) => {
          if (!view || pageId === null || !uiHost().isFindKey(e.nativeEvent)) return;
          e.preventDefault();
          e.stopPropagation();
          setFind((key) => (key ?? 0) + 1);
        }}
      >
        <div
          className={
            compact
              ? "contents"
              : "flex shrink-0 items-center rounded-pill bg-foreground/[0.06] p-0.5"
          }
        >
          {!compact || history.back ? (
            <HintTooltip label="Back" hint={uiHost().shortcutText("mod+[")} side="bottom">
              <IconButton
                label="Back"
                className="rounded-pill"
                disabled={!history.back}
                onClick={() => view?.goBack()}
              >
                <ArrowLeftIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : null}
          {!compact || history.forward ? (
            <HintTooltip label="Forward" hint={uiHost().shortcutText("mod+]")} side="bottom">
              <IconButton
                label="Forward"
                className="rounded-pill"
                disabled={!history.forward}
                onClick={() => view?.goForward()}
              >
                <ArrowRightIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : null}
          {compact ? null : <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />}
          {tab.loading ? (
            <HintTooltip label="Stop" side="bottom">
              <IconButton label="Stop" className="rounded-pill" onClick={() => view?.stop()}>
                <XIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : compact ? null : (
            <HintTooltip label="Reload" hint={uiHost().shortcutText("mod+r")} side="bottom">
              <IconButton
                label="Reload"
                className="rounded-pill"
                disabled={!view}
                onClick={() => view?.reload()}
              >
                <RotateCwIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          )}
        </div>
        <AddressBar
          compact={compact}
          url={tab.url}
          focusRequest={active ? addressRequest : 0}
          onNavigate={navigate}
          onSiteDataCleared={reloadSite}
        />
        <ControlButton control={tab.control} pageId={pageId} />
        {src ? <ExtensionToolbar /> : null}
        {active ? <DownloadsButton /> : null}
        <PageMenu
          compact={compact}
          url={tab.url}
          getView={pageId !== null && view ? () => view : null}
          onFind={() => setFind((key) => (key ?? 0) + 1)}
          onHistory={() => setHistoryOpen(true)}
          onDiagnostics={() => setDiagnosticsOpen(true)}
        />
        {historyOpen ? <HistoryDialog onClose={() => setHistoryOpen(false)} /> : null}
        {diagnosticsOpen ? <DiagnosticsDialog onClose={() => setDiagnosticsOpen(false)} /> : null}
      </div>
      {tab.waiting ? (
        <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border/70 bg-foreground/[0.03] px-3">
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

/**
 * Who has the page, when an agent has been in it: its debugger still attached, or the user's
 * hold keeping agents out. Shown only then, so it says what main reports, never a guess.
 */
function ControlButton({
  control,
  pageId,
}: {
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
        className="shrink-0 rounded-pill"
        onClick={() => (agent ? takeControl(pageId) : letAgentsIn(pageId))}
      >
        <HandIcon className="size-3.5" />
        {agent ? "Take control" : "Let agents in"}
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
