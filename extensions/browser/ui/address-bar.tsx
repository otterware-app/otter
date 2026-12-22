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
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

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
import { useBrowser } from "./store";

export function AddressBar({
  compact = false,
  start = false,
  url,
  tabId,
  onNavigate,
  onSiteDataCleared,
}: {
  compact?: boolean;
  url: string;
  tabId: string | undefined;
  onNavigate: (url: string) => void;
  onSiteDataCleared?: () => void;
  start?: boolean;
}) {
  const { inputRef, inputHandlers, editing, draft, suggestions, highlight, go, goToDraft } =
    useAddressInput({ start, url, tabId, onNavigate });
  const origin = URL.parse(url)?.origin;
  return (
    <div
      className={cn(
        "group/address search-field relative mx-auto flex min-w-0 items-center",
        start ? "h-14 w-full gap-3 pr-3 pl-5" : "h-8 max-w-[56rem] flex-1 hover:bg-row-highlight",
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
        value={editing ? draft : url && hostOf(url)}
        {...inputHandlers}
        className={inputClassName({ start, compact, editing, empty: !url })}
      />
      {start ? (
        <IconButton
          label="Go"
          className="size-8 rounded-pill bg-foreground text-background hover:bg-foreground/80 disabled:bg-foreground/10 disabled:text-foreground"
          disabled={!draft.trim()}
          onClick={goToDraft}
        >
          <ArrowRightIcon className="size-4" />
        </IconButton>
      ) : null}
      {suggestions.length > 0 ? (
        <SuggestionList suggestions={suggestions} highlight={highlight} onPick={go} />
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

function nextHighlight(at: number, by: 1 | -1, count: number): number {
  if (by === 1) return (at + 1) % count;
  return at <= 0 ? count - 1 : at - 1;
}

function inputClassName({
  start,
  compact,
  editing,
  empty,
}: Record<"start" | "compact" | "editing" | "empty", boolean>) {
  const alignment = editing ? "text-left" : "text-center";
  return cn(
    "h-full min-w-0 flex-1 bg-transparent px-9 text-sm text-foreground outline-none placeholder:text-muted-foreground",
    start ? "px-0 text-left text-base" : alignment,
    compact && [
      "truncate pr-2 text-left text-body",
      (editing || empty) && "px-2",
      !editing && "text-muted-foreground",
    ],
  );
}

function useAddressInput({
  start,
  url,
  tabId,
  onNavigate,
}: {
  start: boolean;
  url: string;
  tabId: string | undefined;
  onNavigate: (url: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const suggestions = useSuggestions(focused && typed !== url ? typed : null);
  const focusRequested = useBrowser((s) => s.addressFocus === tabId);
  useEffect(() => {
    if (!focusRequested) return;
    inputRef.current?.focus();
    useBrowser.setState({ addressFocus: null });
  }, [focusRequested]);

  const draft = typed ?? "";
  const go = (next: string) => {
    onNavigate(next);
    inputRef.current?.blur();
  };
  const goToDraft = () => {
    const next = addressToUrl(draft);
    if (next) go(next);
  };
  const inputHandlers = {
    onFocus: (e: FocusEvent<HTMLInputElement>) => {
      setFocused(true);
      if (start) return;
      setTyped(url);
      const input = e.currentTarget;
      requestAnimationFrame(() => {
        if (document.activeElement === input) input.select();
      });
    },
    onBlur: () => {
      setFocused(false);
      if (!start) setTyped(null);
      setHighlight(-1);
    },
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      setTyped(e.target.value);
      setHighlight(-1);
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setTyped(null);
        e.currentTarget.blur();
      } else if (e.key === "Enter") {
        const picked = suggestions[highlight];
        if (!picked) goToDraft();
        else if (picked.url) go(picked.url);
      } else if (suggestions.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const by = e.key === "ArrowDown" ? 1 : -1;
        setHighlight((at) => nextHighlight(at, by, suggestions.length));
      }
    },
  };
  return {
    inputRef,
    inputHandlers,
    draft,
    editing: focused || (start && typed !== null),
    suggestions,
    highlight,
    go,
    goToDraft,
  };
}

function SuggestionList({
  suggestions,
  highlight,
  onPick,
}: {
  suggestions: ReturnType<typeof useSuggestions>;
  highlight: number;
  onPick: (url: string) => void;
}) {
  const pickBeforeBlurClosesTheList = (event: MouseEvent, url: string) => {
    event.preventDefault();
    onPick(url);
  };
  return (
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
          onMouseDown={(event) => pickBeforeBlurClosesTheList(event, s.url)}
          className={cn(
            "flex min-h-8 min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-1 text-left",
            i === highlight ? "bg-row-highlight" : "hover:bg-accent-surface",
          )}
        >
          <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-body text-foreground">
            {s.title || hostOf(s.url)}
          </span>
          <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
            {s.url.replace(/^https?:\/\/(www\.)?/, "")}
          </span>
        </button>
      ))}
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
                "absolute left-0.5 rounded-pill data-popup-open:control-pressed",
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
