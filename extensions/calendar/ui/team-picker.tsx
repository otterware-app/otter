import { useState } from "react";
import { SearchIcon } from "lucide-react";
import { useDebouncedValue } from "@otter/client/use-debounced-value";
import { useSuggestContacts } from "@otter/otter-web/extension-kit/extensions/contacts";
import type { Teammate } from "./preferences";
import { Kbd } from "@otter/ui/components/kbd";
import { cn } from "@otter/ui/lib/utils";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function TeamPicker({
  team,
  onPick,
  onClose,
}: {
  /** The team they join; none, they're only looked at for now. */
  team: string | undefined;
  onPick: (teammate: Teammate) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const typed = query.trim();
  const search = useDebouncedValue(typed, 80);
  const suggestions = useSuggestContacts(search, !!typed);
  const suggested =
    typed && typed === search && !suggestions.isPlaceholderData ? (suggestions.data ?? []) : [];
  const options: Teammate[] = [
    ...suggested.map((c) => ({ email: c.email, name: c.name || c.email })),
    ...(EMAIL.test(typed) && !suggested.some((c) => c.email.toLowerCase() === typed.toLowerCase())
      ? [{ email: typed, name: typed }]
      : []),
  ];
  const at = Math.min(highlight, Math.max(options.length - 1, 0));
  const pick = (teammate: Teammate | undefined) => {
    if (!teammate) return;
    onPick(teammate);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex justify-center bg-black/20 pt-[18vh]"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label={team ? `Add to ${team}` : "Show a teammate's calendar"}
        className="dialog-glass flex h-fit w-[520px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border text-foreground animate-calendar-pop"
      >
        <div className="flex h-12 items-center gap-3 px-4">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            placeholder={team ? `Add someone to ${team}…` : "Show a teammate's calendar…"}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlight((h) => Math.max(0, Math.min(h + 1, options.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlight((h) => Math.max(h - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                pick(options[at]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-md outline-none placeholder:text-placeholder"
          />
        </div>
        {options.length ? (
          <div className="flex max-h-72 flex-col gap-px overflow-y-auto border-t border-border/60 p-1.5">
            {options.map((option, i) => (
              <button
                key={option.email}
                type="button"
                onPointerEnter={() => setHighlight(i)}
                onClick={() => pick(option)}
                className={cn(
                  "flex h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm outline-none",
                  i === at && "bg-foreground/[0.07]",
                )}
              >
                <span className="min-w-0 max-w-[60%] shrink-0 truncate font-medium">
                  {option.name}
                </span>
                {option.name !== option.email ? (
                  <span className="min-w-0 truncate text-muted-foreground">{option.email}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        <div className="flex h-9 items-center gap-4 border-t border-border/60 px-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Kbd>↑↓</Kbd> Navigate
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd> Select
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>esc</Kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
}
