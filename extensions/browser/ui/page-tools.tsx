import { appApi } from "@otter/otter-web/extension-kit/app-api";
import { useQuery } from "@tanstack/react-query";
import {
  ActivityIcon,
  ArrowUpRightIcon,
  CameraIcon,
  CodeIcon,
  CopyIcon,
  HistoryIcon,
  ImportIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PlusIcon,
  PrinterIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { hostOf } from "@otter/client/web-address";
import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Text } from "@otter/ui/components/text";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";

import type { Visit } from "../protocol.ts";
import { browserCall } from "./bridge";
import { uiHost } from "./host";
import { openTab } from "./store";
import type { PageView } from "./use-browser-page";

export { DownloadsButton } from "./downloads-button";
export type { PageView } from "./use-browser-page";

/** Chrome's zoom steps. */
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

function ZoomRow({ getView }: { getView: () => PageView }) {
  const view = getView();
  const [zoom, setZoom] = useState(() => view.getZoomFactor());
  const step = (by: 1 | -1) => {
    const at = ZOOMS.findIndex((z) => z >= zoom - 0.001);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (at < 0 ? 7 : at) + by))]!;
    view.setZoomFactor(next);
    setZoom(next);
  };
  return (
    <div className="flex items-center gap-2 px-2.5 py-1 text-body text-foreground">
      <span className="flex-1">Zoom</span>
      <div className="flex items-center rounded-pill bg-accent-surface p-0.5 [&_button]:rounded-pill [&_button]:hover:bg-row-highlight">
        <IconButton label="Zoom out" size="icon-xs" onClick={() => step(-1)}>
          <MinusIcon className="size-3.5" />
        </IconButton>
        <Button
          variant="ghost"
          size="xs"
          className="w-12 tabular-nums"
          title="Reset zoom"
          onClick={() => {
            view.setZoomFactor(1);
            setZoom(1);
          }}
        >
          {Math.round(zoom * 100)}%
        </Button>
        <IconButton label="Zoom in" size="icon-xs" onClick={() => step(1)}>
          <PlusIcon className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
}

/** The page's ⋯ menu, ChatGPT's browser's: the page, then the browser's own places. */
export function PageMenu({
  children,
  compact,
  url,
  getView,
  onFind,
  onHistory,
  onDiagnostics,
}: {
  children?: ReactNode;
  compact: boolean;
  url: string;
  getView: (() => PageView) | null;
  onFind: () => void;
  onHistory: () => void;
  onDiagnostics: () => void;
}) {
  // Passing a webview as a prop lets React’s development profiler inspect its cross-origin window.
  const view = getView?.();
  return (
    <DropdownMenu>
      <HintTooltip label="More" side="bottom">
        <DropdownMenuTrigger
          render={
            <IconButton
              label="More"
              className="rounded-pill data-popup-open:control-pressed"
              onKeyDown={(event) => {
                if (
                  compact ||
                  !view ||
                  event.key !== "Tab" ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.currentTarget.getAttribute("aria-expanded") === "true"
                )
                  return;
                event.preventDefault();
                view.focus();
              }}
            />
          }
        >
          <MoreHorizontalIcon className="size-4" />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="end" className="w-64">
        {children}
        {view ? (
          <>
            {compact ? (
              <DropdownMenuItem
                icon={<RotateCwIcon />}
                accelerator={uiHost().shortcutText("mod+r")}
                onClick={() => view.reload()}
              >
                Reload
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              icon={<SearchIcon className="size-4" />}
              accelerator={uiHost().shortcutText("mod+f")}
              onClick={onFind}
            >
              Find in Page
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<PrinterIcon className="size-4" />}
              onClick={() => void view.print().catch(() => {})}
            >
              Print…
            </DropdownMenuItem>
            <ZoomRow getView={() => view} />
            <DropdownMenuItem
              icon={<CameraIcon className="size-4" />}
              onClick={async () => {
                const copied = await browserCall("browser:screenshot", view.getWebContentsId());
                if (copied) toast.success("Screenshot copied");
              }}
            >
              Take a Screenshot
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {url ? (
          <>
            <DropdownMenuItem
              icon={<ArrowUpRightIcon className="size-4" />}
              onClick={() => void appApi.openExternal(url).catch(() => {})}
            >
              Open in Default Browser
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={<CopyIcon className="size-4" />}
              onClick={() => void navigator.clipboard.writeText(url)}
            >
              Copy Link
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem icon={<HistoryIcon className="size-4" />} onClick={onHistory}>
          History
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<ImportIcon className="size-4" />}
          onClick={() => uiHost().openSettings()}
        >
          Import from Another Browser…
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Trash2Icon className="size-4" />}
          onClick={() => uiHost().openSettings()}
        >
          Clear Browsing Data…
        </DropdownMenuItem>
        {view ? (
          <DropdownMenuItem
            icon={<CodeIcon className="size-4" />}
            onClick={() => view.openDevTools()}
          >
            Developer Tools
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem icon={<ActivityIcon className="size-4" />} onClick={onDiagnostics}>
          Browser Diagnostics…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          icon={<SettingsIcon className="size-4" />}
          onClick={() => uiHost().openSettings()}
        >
          Browser Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const day = (time: number) =>
  new Date(time).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

/** History: the pages visited, newest first, by day; searchable, each opening in a new tab. */
export function HistoryDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const history = useQuery({
    queryKey: ["browser-history", query],
    queryFn: () => browserCall("browser:history", { query }),
  });
  const visits = history.data ?? [];
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && onClose()}
      title="History"
      size="xl"
      destructiveAction={{
        label: "Clear History",
        onClick: async () => {
          await browserCall("browser:clearHistory");
          void history.refetch();
        },
      }}
    >
      <div className="flex flex-col gap-2">
        <Input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search history"
          aria-label="Search history"
          className="search-field px-3"
        />
        <div className="flex max-h-[60vh] flex-col overflow-y-auto">
          {visits.length === 0 ? (
            <Text variant="small" color="secondary" className="py-6 text-center">
              {query ? "Nothing matches." : "Pages you visit show here."}
            </Text>
          ) : null}
          {visits.map((visit, i) => (
            <div key={`${visit.time}-${visit.url}`}>
              {i === 0 || day(visits[i - 1]!.time) !== day(visit.time) ? (
                <Text variant="small-strong" color="secondary" as="div" className="pt-3 pb-1">
                  {day(visit.time)}
                </Text>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  openTab(visit.url);
                  onClose();
                }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-1.5 text-left outline-none hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
              >
                <span className="w-16 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {new Date(visit.time).toLocaleTimeString(undefined, {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{visit.title || visit.url}</span>
                <span className="max-w-48 shrink-0 truncate text-xs text-muted-foreground">
                  {hostOf(visit.url)}
                </span>
              </button>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/** What the address bar suggests from history for what's typed. */
export function useSuggestions(typed: string | null): Visit[] {
  const [suggestions, setSuggestions] = useState<{ typed: string; visits: Visit[] } | null>(null);
  useEffect(() => {
    if (!typed?.trim()) return;
    let current = true;
    const timer = setTimeout(() => {
      void browserCall("browser:suggest", typed)
        .then((found) => {
          if (current) setSuggestions({ typed, visits: found });
        })
        .catch(() => {
          if (current) setSuggestions(null);
        });
    }, 80);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [typed]);
  return suggestions && typed === suggestions.typed ? suggestions.visits : [];
}
