import { useState } from "react";
import { BookmarkPlusIcon, HistoryIcon, Settings2Icon } from "lucide-react";
import { useLab } from "@otter/client/flags";
import { hostOf } from "@otter/client/web-address";
import { Button } from "@otter/ui/components/button";
import type { WorkspaceProps } from "@otter/otter-web/extension-kit/extensions/types";
import { AddressBar } from "./address-bar";
import { BookmarkEditor, newBookmark } from "./bookmark-controls";
import { BrowserModuleIcon } from "./browser-module-icon";
import { BrowserTabIcon } from "./browser-view";
import { uiHost } from "./host";
import { HistoryDialog } from "./page-tools";
import {
  closeTab,
  navigateTab,
  openTab,
  pinnedBrowserTabs,
  selectTab,
  useBrowser,
  type BrowserTab,
} from "./store";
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
  const [dialog, setDialog] = useState<"history" | ReturnType<typeof newBookmark> | null>(null);
  const focusRequest = useBrowser((s) =>
    blank && s.addressFocus?.tabId === blank.id ? s.addressFocus.seq : 0,
  );
  const open = (url: string) => {
    if (blank) navigateTab(blank.id, url);
    go({ location: "tab", item: blank?.id ?? openTab(url) });
  };
  const jump = (tab: BrowserTab) => {
    if (blank && !blank.chatId && !blank.pinned) closeTab(blank.id);
    selectTab(tab.id);
    go({ location: "tab", item: tab.id });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col items-center px-6 pt-[clamp(3rem,22vh,17rem)] pb-12">
        {home === "pinned" ? (
          <BrowserModuleIcon selected={false} className="mb-7 size-12 text-muted-foreground/40" />
        ) : null}
        <AddressBar start url="" focusRequest={focusRequest} onNavigate={open} />
        {home === "pinned" ? (
          <>
            {pinned.length ? (
              <div className="mt-7 flex w-full flex-wrap justify-center gap-2">
                {pinned.map((tab) => {
                  const url = tab.pinnedUrl || tab.url;
                  return (
                    <Button
                      key={tab.id}
                      title={url}
                      onClick={() => jump(tab)}
                      className="h-auto max-w-full basis-[calc(25%-0.375rem)] min-w-[min(100%,8.5rem)] shrink flex-col gap-2.5 rounded-xl bg-muted py-4 hover:bg-row-highlight"
                    >
                      <BrowserTabIcon tab={tab} className="size-6" />
                      <span className="flex w-full min-w-0 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium">{tabTitle(tab)}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {hostOf(url)}
                        </span>
                      </span>
                    </Button>
                  );
                })}
              </div>
            ) : null}
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Button
                size="sm"
                variant="ghost-muted"
                className="rounded-pill"
                onClick={() => setDialog("history")}
              >
                <HistoryIcon />
                History
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                className="rounded-pill"
                onClick={() => setDialog(newBookmark())}
              >
                <BookmarkPlusIcon />
                Add bookmark
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                className="rounded-pill"
                onClick={() => uiHost().openSettings()}
              >
                <Settings2Icon />
                Browser settings
              </Button>
            </div>
            {dialog === "history" ? (
              <HistoryDialog onClose={() => setDialog(null)} />
            ) : dialog ? (
              <BookmarkEditor item={dialog} onClose={() => setDialog(null)} />
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
