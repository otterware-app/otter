import { useEffect, useRef, useState } from "react";
import { GlobeIcon, SearchIcon } from "lucide-react";
import { faviconFor } from "@otter/browser/ui/browser-view";
import {
  closeTab,
  navigateTab,
  openTab,
  pinnedBrowserTabs,
  selectTab,
  useBrowser,
  type BrowserTab,
} from "@otter/browser/ui/store";
import { useLab } from "@otter/client/flags";
import { addressToUrl, hostOf } from "@otter/client/web-address";
import type { WorkspaceProps } from "../extensions/types";
import { tabTitle } from "./tab-actions";

export function BrowserStart({
  blank,
  go,
}: {
  blank: BrowserTab | null;
  go: WorkspaceProps["go"];
}) {
  const home = useLab("browser:new-tab-home");
  const pinned = pinnedBrowserTabs(useBrowser((s) => s.tabs));
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const focusRequest = useBrowser((s) =>
    blank && s.addressFocus?.tabId === blank.id ? s.addressFocus.seq : 0,
  );
  useEffect(() => {
    if (focusRequest) inputRef.current?.focus();
  }, [focusRequest]);

  const open = (url: string) => {
    if (blank) {
      navigateTab(blank.id, url);
      go({ location: "tab", item: blank.id });
    } else {
      go({ location: "tab", item: openTab(url) });
    }
  };
  const jump = (tab: BrowserTab) => {
    if (blank) closeTab(blank.id);
    selectTab(tab.id);
    go({ location: "tab", item: tab.id });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col items-stretch gap-8 px-6 pt-[18vh] pb-12">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={inputRef}
            aria-label="Address"
            placeholder="Search or enter a URL"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === "Enter") {
                const url = addressToUrl(draft);
                if (url) open(url);
              }
            }}
            className="h-11 w-full rounded-pill bg-foreground/[0.06] pr-4 pl-11 text-sm text-foreground outline-none placeholder:text-muted-foreground hover:bg-foreground/[0.09] focus:bg-foreground/[0.09]"
          />
        </div>
        {home === "pinned" ? (
          pinned.length > 0 ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
              {pinned.map((tab) => {
                const url = tab.pinnedUrl || tab.url;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    title={url}
                    onClick={() => jump(tab)}
                    className="flex min-w-0 cursor-pointer flex-col items-center gap-2.5 rounded-xl px-3 py-4 text-center outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <SiteIcon tab={tab} />
                    <span className="flex w-full min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm text-foreground">{tabTitle(tab)}</span>
                      {url ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {hostOf(url)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-center text-sm text-muted-foreground">
              Pin tabs from the sidebar to keep your favorite sites a click away.
            </p>
          )
        ) : null}
      </div>
    </div>
  );
}

function SiteIcon({ tab }: { tab: BrowserTab }) {
  const url = tab.pinnedUrl || tab.url;
  const src = tab.favicon ?? (url ? faviconFor(url) : null);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.05]">
      {src && failed !== src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="size-6 rounded-md"
          onError={() => setFailed(src)}
        />
      ) : (
        <GlobeIcon className="size-5 text-muted-foreground" />
      )}
    </span>
  );
}
