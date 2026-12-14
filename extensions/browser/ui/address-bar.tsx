import { appApi } from "@otter/otter-web/extension-kit/app-api";
import {
  ArrowUpRightIcon,
  ArrowRightIcon,
  SearchIcon,
  GlobeIcon,
  LockIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { addressToUrl, hostOf } from "@otter/client/web-address";
import { IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { browserCall } from "./bridge";
import { useSuggestions } from "./page-tools";

export function AddressBar({
  compact = false,
  start = false,
  url,
  focusRequest,
  onNavigate,
  onSiteDataCleared,
}: {
  compact?: boolean;
  url: string;
  focusRequest: number;
  onNavigate: (url: string) => void;
  onSiteDataCleared?: () => void;
  start?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  // A request made while the page was hidden waits until it shows, and is answered once.
  const answered = useRef(0);
  useEffect(() => {
    if (!focusRequest || focusRequest === answered.current) return;
    answered.current = focusRequest;
    inputRef.current?.focus();
  }, [focusRequest]);
  const [focused, setFocused] = useState(false);
  const editing = focused || (start && draft !== null);
  const origin = URL.parse(url)?.origin;
  // What history suggests for what's typed (not for the address as it was).
  const suggestions = useSuggestions(focused && draft !== url ? draft : null);
  const [highlight, setHighlight] = useState(-1);
  const go = (next: string) => {
    onNavigate(next);
    inputRef.current?.blur();
  };
  return (
    <div
      className={cn(
        "group/address relative flex min-w-0 items-center focus-within:bg-foreground/[0.09]",
        compact
          ? "h-8 flex-1 rounded-lg hover:bg-foreground/[0.06]"
          : "mx-auto bg-foreground/[0.06] hover:bg-foreground/[0.09]",
        start &&
          "h-14 w-full gap-3 rounded-2xl border border-border pr-2.5 pl-5 shadow-sm focus-within:border-foreground/25",
        !start && !compact && "h-8 max-w-[56rem] flex-1 rounded-pill",
      )}
    >
      {start ? <SearchIcon className="size-5 shrink-0 text-muted-foreground" /> : null}
      <input
        ref={inputRef}
        aria-label="Address"
        placeholder="Search or enter a URL"
        autoFocus={!url}
        spellCheck={false}
        autoComplete="off"
        value={editing ? (draft ?? "") : url ? hostOf(url) : ""}
        onFocus={(e) => {
          setFocused(true);
          if (start) return;
          setDraft(url);
          const input = e.currentTarget;
          requestAnimationFrame(() => {
            if (document.activeElement === input) input.select();
          });
        }}
        onBlur={() => {
          setFocused(false);
          if (!start) setDraft(null);
          setHighlight(-1);
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          setHighlight(-1);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            setDraft(null);
            e.currentTarget.blur();
          } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && suggestions.length > 0) {
            e.preventDefault();
            const n = suggestions.length;
            setHighlight((at) => (e.key === "ArrowDown" ? (at + 1) % n : (at - 1 + n) % n));
          } else if (e.key === "Enter") {
            const picked = suggestions[highlight];
            const next = picked ? picked.url : addressToUrl(draft ?? "");
            if (next) go(next);
          }
        }}
        className={cn(
          "h-full min-w-0 flex-1 bg-transparent px-9 text-sm text-foreground outline-none placeholder:text-muted-foreground",
          start ? "px-0 text-left text-base" : editing ? "text-left" : "text-center",
          compact && "truncate pr-2 text-left text-body",
          compact && (editing || !url) && "px-2",
          compact && !editing && "text-muted-foreground",
        )}
      />
      {start ? (
        <IconButton
          label="Go"
          className="size-8 rounded-xl bg-foreground text-background hover:bg-foreground/80 disabled:bg-foreground/10 disabled:text-foreground"
          disabled={!draft?.trim()}
          onClick={() => {
            const next = addressToUrl(draft ?? "");
            if (next) go(next);
          }}
        >
          <ArrowRightIcon className="size-4" />
        </IconButton>
      ) : null}
      {suggestions.length > 0 ? (
        <div
          role="listbox"
          className="dropdown-glass absolute top-full right-0 left-0 z-30 mt-1 flex flex-col rounded-3xl p-(--menu-inset) shadow-overlay"
        >
          {suggestions.map((s, i) => (
            <button
              key={s.url}
              type="button"
              role="option"
              aria-selected={i === highlight}
              // Before the input's blur drops the list.
              onMouseDown={(e) => {
                e.preventDefault();
                go(s.url);
              }}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-primary/15 margin:hover:bg-accent-surface",
                i === highlight && "bg-primary/15 margin:bg-accent-surface",
              )}
            >
              <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate text-sm text-foreground">
                {s.title || hostOf(s.url)}
              </span>
              <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
                {s.url.replace(/^https?:\/\/(www\.)?/, "")}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {onSiteDataCleared && origin && origin !== "null" && !editing ? (
        <>
          <SiteInfo compact={compact} url={url} origin={origin} onCleared={onSiteDataCleared} />
          {!compact ? (
            <HintTooltip label="Open in default browser" side="bottom">
              <IconButton
                label="Open in default browser"
                className="absolute right-0.5 rounded-pill opacity-0 group-hover/address:opacity-100 focus-visible:opacity-100"
                onClick={() => void appApi.openExternal(url).catch(() => {})}
              >
                <ArrowUpRightIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function SiteInfo({
  compact,
  url,
  origin,
  onCleared,
}: {
  compact: boolean;
  url: string;
  origin: string;
  onCleared: () => void;
}) {
  const secure = url.startsWith("https:");
  const clear = async () => {
    try {
      await browserCall("browser:clearData", { origin });
      toast.success(`Cleared ${hostOf(url)}'s cookies and data`);
      onCleared();
    } catch (error) {
      toast.error(`Couldn't clear the site's data: ${error}`);
    }
  };
  return (
    <DropdownMenu>
      <HintTooltip label="View site information" side="bottom">
        <DropdownMenuTrigger
          render={
            <IconButton
              label="View site information"
              className={cn(
                "absolute left-0.5 rounded-pill",
                !compact &&
                  "opacity-0 group-hover/address:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
              )}
            />
          }
        >
          <SlidersHorizontalIcon className="size-4" />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="truncate">{hostOf(url)}</DropdownMenuLabel>
        <p className="flex items-center gap-2 px-2.5 pb-2 text-body text-muted-foreground">
          {secure ? (
            <LockIcon className="size-3.5 shrink-0" />
          ) : (
            <TriangleAlertIcon className="size-3.5 shrink-0" />
          )}
          {secure ? "Connection is secure" : "Not secure: what you send here can be read"}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void clear()}>
          Clear cookies and site data
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
