import { useState } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloudIcon,
  MousePointer2Icon,
  RotateCwIcon,
} from "lucide-react";
import { type WebBrowserSessionState } from "./session";
import { addressToUrl, hostOf } from "@otter/client/web-address";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";
import { cn } from "@otter/ui/lib/utils";

export function BrowserToolbar({
  agentName,
  state,
  send,
  onControl,
}: {
  agentName: string;
  state: WebBrowserSessionState;
  send: (event: { type: string; [key: string]: unknown }) => void;
  onControl: (take: boolean) => void;
}) {
  const [address, setAddress] = useState<string | null>(null);
  const { tab, controlling, taking, controlError, page } = state;
  const live = state.status === "live";
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-workspace border-b border-border/70 px-3">
        <HintTooltip
          label={`${agentName}'s browser, running on the OpenClaw gateway`}
          side="bottom"
        >
          <span className="flex h-8 shrink-0 items-center gap-1.5 rounded-pill bg-foreground/[0.06] px-3 text-xs font-medium text-foreground">
            <CloudIcon className="size-3.5 text-muted-foreground" />
            {agentName}
            {live ? (
              <span className="size-1.5 rounded-full bg-destructive" aria-label="Live" />
            ) : null}
          </span>
        </HintTooltip>
        {controlling ? (
          <div className="flex shrink-0 items-center rounded-pill bg-foreground/[0.06] p-0.5">
            <HintTooltip label="Back" side="bottom">
              <IconButton
                label="Back"
                className="rounded-pill"
                onClick={() => send({ type: "history", delta: -1 })}
              >
                <ArrowLeftIcon className="size-4" />
              </IconButton>
            </HintTooltip>
            <HintTooltip label="Forward" side="bottom">
              <IconButton
                label="Forward"
                className="rounded-pill"
                onClick={() => send({ type: "history", delta: 1 })}
              >
                <ArrowRightIcon className="size-4" />
              </IconButton>
            </HintTooltip>
            <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
            <HintTooltip label="Reload" side="bottom">
              <IconButton
                label="Reload"
                className="rounded-pill"
                onClick={() => send({ type: "reload" })}
              >
                <RotateCwIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          </div>
        ) : null}
        {controlling ? (
          <input
            aria-label="Address"
            placeholder="Enter a URL"
            spellCheck={false}
            autoComplete="off"
            value={address ?? (page ? hostOf(page) : "")}
            onFocus={(e) => {
              setAddress(page ?? "");
              const input = e.currentTarget;
              requestAnimationFrame(() => input.select());
            }}
            onBlur={() => setAddress(null)}
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") e.currentTarget.blur();
              if (e.key !== "Enter") return;
              const url = addressToUrl(address ?? "");
              if (url) send({ type: "navigate", url });
              e.currentTarget.blur();
            }}
            className={cn(
              "mx-auto h-8 min-w-0 max-w-[56rem] flex-1 rounded-pill bg-foreground/[0.06] px-4 text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus:bg-foreground/[0.09]",
              address === null ? "text-center" : "text-left",
            )}
          />
        ) : (
          <div
            title={page}
            className="mx-auto flex h-8 min-w-0 max-w-[56rem] flex-1 items-center justify-center rounded-pill bg-foreground/[0.06] px-4 text-sm text-foreground"
          >
            <span className="truncate">{page ? hostOf(page) : `${agentName}'s browser`}</span>
          </div>
        )}
        {tab ? (
          <button
            type="button"
            onClick={() => onControl(!(controlling || taking))}
            className={cn(
              "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-pill px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              controlling
                ? "bg-foreground text-background hover:bg-foreground/85"
                : "bg-foreground/[0.06] text-foreground hover:bg-foreground/[0.09]",
            )}
          >
            {taking && !controlling ? (
              <Spinner className="size-3.5" />
            ) : (
              <MousePointer2Icon className="size-3.5" />
            )}
            {controlling ? "Release control" : taking ? "Taking control…" : "Take control"}
          </button>
        ) : null}
      </div>
      {controlError && !controlling ? (
        <p className="shrink-0 border-b border-border/70 px-3 py-1.5 text-xs text-destructive">
          {controlError}
        </p>
      ) : null}
    </>
  );
}
