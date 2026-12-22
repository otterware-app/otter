import { TriangleAlertIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { hostOf } from "@otter/client/web-address";
import { Button } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";

import { uiHost } from "./host";
import { PageToolbar } from "./page-toolbar";
import { PermissionPrompt } from "./permission-prompt";
import { StartPage } from "./start-page";
import { closePageRef, navigateTab, type BrowserTab } from "./store";
import { useBrowserPage, type Webview } from "./use-browser-page";

export function faviconFor(url: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(url))}&sz=64`;
}

const PARTITION = "persist:browser";
const allowPopupsAsStringReactKeeps = { allowpopups: "true" } as unknown as {
  allowpopups?: boolean;
};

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
  const page = useBrowserPage(tab, active);
  const { setNode, pageId, src, failure, crashed, find, getView, getAttachedView } = page;
  return (
    <>
      <PageToolbar
        tab={tab}
        page={page}
        active={active}
        compact={compact}
        toolbar={toolbar}
        toolbarWidth={toolbarWidth}
      />
      {tab.waiting ? (
        <WaitingBar text={tab.waiting.text} onCancel={() => closePageRef.current(tab.id)} />
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {src ? (
          <webview
            ref={setNode}
            src={src}
            partition={PARTITION}
            {...allowPopupsAsStringReactKeeps}
            className="flex min-h-0 flex-1 bg-white"
          />
        ) : (
          <StartPage onNavigate={(url) => navigateTab(tab.id, url)} />
        )}
        {src ? <PermissionPrompt pageId={pageId} /> : null}
        {getAttachedView && find !== null ? (
          <div className="absolute top-3 right-3 z-10 w-72 max-w-[calc(100%-1.5rem)]">
            <PageFind
              getView={getAttachedView}
              focusKey={find}
              onClose={() => {
                page.closeFind();
                getView()?.focus();
              }}
            />
          </div>
        ) : null}
        {failure || crashed ? (
          <PageFailure crashed={crashed} reason={failure} onReload={() => getView()?.reload()} />
        ) : null}
      </div>
    </>
  );
});

function WaitingBar({ text, onCancel }: { text: string; onCancel: () => void }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-border/70 bg-muted px-3">
      <Spinner className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-body text-foreground">{text}</span>
      <Button size="xs" variant="ghost-muted" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function PageFailure({
  crashed,
  reason,
  onReload,
}: {
  crashed: boolean;
  reason: string | null;
  onReload: () => void;
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-canvas p-6 text-center">
      <TriangleAlertIcon className="mb-1 size-6 text-muted-foreground" />
      <p className="text-sm font-medium text-foreground">
        {crashed ? "This page crashed" : "This page couldn't load"}
      </p>
      {reason && !crashed ? (
        <p className="max-w-80 text-body text-muted-foreground">{reason}</p>
      ) : null}
      <Button size="sm" className="mt-2" onClick={onReload}>
        {crashed ? "Reload" : "Try again"}
      </Button>
    </div>
  );
}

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
