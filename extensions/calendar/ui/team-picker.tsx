import { useState } from "react";
import { Command, CommandInput, CommandItem, CommandList } from "@otter/ui/components/command";
import { Dialog, DialogContent, DialogTitle } from "@otter/ui/components/dialog";
import { useDebouncedValue } from "@otter/client/use-debounced-value";
import { useSuggestContacts } from "@otter/otter-web/extension-kit/extensions/contacts";
import type { Teammate } from "./preferences";
import { Kbd } from "@otter/ui/components/kbd";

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
  const title = team ? `Add someone to ${team}` : "Show a teammate's calendar";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="large"
        className="top-[18vh] max-h-[78vh] translate-y-0 overflow-hidden rounded-3xl"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <Command
          items={options}
          itemToStringValue={(teammate: Teammate) => teammate.email}
          mode="none"
          value={query}
          onValueChange={setQuery}
        >
          <CommandInput aria-label={title} placeholder={`${title}…`} />
          <CommandList className="max-h-72 border-b border-border/50">
            {(option: Teammate) => (
              <CommandItem
                key={option.email}
                value={option}
                onClick={() => {
                  onPick(option);
                  onClose();
                }}
              >
                <span className="min-w-0 max-w-[60%] shrink-0 truncate font-medium">
                  {option.name}
                </span>
                {option.name !== option.email ? (
                  <span className="min-w-0 truncate text-muted-foreground">{option.email}</span>
                ) : null}
              </CommandItem>
            )}
          </CommandList>
        </Command>
        <div className="flex h-9 shrink-0 items-center gap-4 px-4 text-xs text-muted-foreground">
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
      </DialogContent>
    </Dialog>
  );
}
