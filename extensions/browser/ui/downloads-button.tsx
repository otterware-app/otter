import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadIcon, FileIcon, FolderIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button, IconButton } from "@otter/ui/components/button";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { Text } from "@otter/ui/components/text";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import type { DownloadAction } from "../protocol.ts";
import { browserCall, onBrowser } from "./bridge";

const DOWNLOADS_KEY = ["browser-downloads"];

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const act = (id: number, action: DownloadAction) =>
  void browserCall("browser:downloadAction", { id, action });

/** The toolbar's downloads, Chrome's bubble: there once something's downloaded, open as one starts. */
export function DownloadsButton() {
  const queryClient = useQueryClient();
  const downloads = useQuery({
    queryKey: DOWNLOADS_KEY,
    queryFn: () => browserCall("browser:downloads"),
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [{ open, preview }, setBubble] = useState({ open: false, preview: false });
  useEffect(() => {
    const offChanged = onBrowser("browser:downloadsChanged", () => {
      void queryClient.invalidateQueries({ queryKey: DOWNLOADS_KEY });
    });
    const offStarted = onBrowser("browser:downloadStarted", () =>
      setBubble((current) => (current.open ? current : { open: true, preview: true })),
    );
    return () => {
      offChanged();
      offStarted();
    };
  }, [queryClient]);
  const list = downloads.data ?? [];
  if (list.length === 0) return null;
  const busy = list.some((d) => d.state === "progressing");
  return (
    <Popover
      open={open}
      modal={!preview}
      onOpenChange={(next, event) => {
        if (open && preview && event.reason === "trigger-press") {
          setBubble({ open: true, preview: false });
          popup.current?.focus({ preventScroll: true });
        } else {
          setBubble({ open: next, preview: !next && preview });
        }
      }}
    >
      <HintTooltip label="Downloads" side="bottom">
        <PopoverTrigger
          ref={trigger}
          render={
            <IconButton
              label="Downloads"
              className="rounded-pill data-popup-open:control-pressed"
            />
          }
        >
          <DownloadIcon className={cn("size-4", busy && "text-primary")} />
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        ref={popup}
        align="end"
        width="md"
        padding="none"
        initialFocus={preview ? false : undefined}
        finalFocus={preview ? false : trigger}
      >
        <div className="p-(--menu-inset)">
          <div className="flex items-center justify-between px-2.5 pb-1">
            <Text variant="strong">Downloads</Text>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => void browserCall("browser:clearDownloads")}
            >
              Clear
            </Button>
          </div>
          <div className="flex max-h-80 flex-col overflow-y-auto">
            {list.map((d) => (
              <div
                key={d.id}
                className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 hover:bg-accent-surface"
              >
                <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col text-left"
                  disabled={d.state !== "completed"}
                  onClick={() => act(d.id, "open")}
                >
                  <span
                    className={cn("truncate text-sm", d.state === "cancelled" && "line-through")}
                  >
                    {d.filename}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {d.state === "progressing"
                      ? `${size(d.received)}${d.total ? ` of ${size(d.total)}` : ""}${d.paused ? " · Paused" : ""}`
                      : d.state === "completed"
                        ? size(d.received)
                        : d.state === "cancelled"
                          ? "Cancelled"
                          : "Failed"}
                  </span>
                  {d.state === "progressing" && d.total > 0 ? (
                    <span className="mt-1 h-1 overflow-hidden rounded-full bg-foreground/10">
                      <span
                        className="block h-full bg-primary"
                        style={{ width: `${(d.received / d.total) * 100}%` }}
                      />
                    </span>
                  ) : null}
                </button>
                {d.state === "completed" ? (
                  <IconButton
                    label="Show in Folder"
                    size="icon-xs"
                    onClick={() => act(d.id, "show")}
                  >
                    <FolderIcon className="size-3.5" />
                  </IconButton>
                ) : d.state === "progressing" ? (
                  <IconButton label="Cancel" size="icon-xs" onClick={() => act(d.id, "cancel")}>
                    <XIcon className="size-3.5" />
                  </IconButton>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
