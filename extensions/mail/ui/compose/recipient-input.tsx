import { withOccurrenceKeys } from "../../client/list-keys.ts";
import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { XIcon } from "lucide-react";
import { useDebouncedValue, useSuggestContacts } from "../../client/hooks.ts";
import {
  splitAddressList,
  addressInput,
  parseAddressEntry,
  formatAddressEntry,
} from "../../client/address.ts";
import { SenderAvatar } from "../sender-avatar";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { Popover, PopoverPopup } from "@otter/ui/components/popover";
import { chipVariants } from "@otter/ui/components/chip";

export const RecipientInput = forwardRef<
  HTMLInputElement,
  {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    ariaLabel: string;
  }
>(function RecipientInput({ value, onChange, placeholder, ariaLabel }, ref) {
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState<{
    value: string;
    entries: string[];
    token: string;
  } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  const draft = editing?.value === value ? editing : null;
  const entries = draft?.entries ?? splitAddressList(value);
  const token = draft?.token ?? "";
  const write = (entries: string[], token: string) => {
    const value = (token ? [...entries, token] : entries).join(", ");
    setEditing(token ? { value, entries, token } : null);
    onChange(value);
  };

  const query = useDebouncedValue(token.trim(), 120);
  const suggestQuery = useSuggestContacts(query, focused && query.length > 0);

  const existing = new Set(entries.map((entry) => parseAddressEntry(entry).email.toLowerCase()));
  const suggestions = (suggestQuery.data ?? [])
    .filter((s) => !existing.has(s.email.toLowerCase()))
    .slice(0, 6);

  const open = focused && !dismissed && !!query && query === token.trim() && suggestions.length > 0;
  useEffect(() => {
    const input = inputRef.current;
    if (!open || !input) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) setDismissed(true);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [open]);

  const active = activeIdx < suggestions.length ? activeIdx : 0;

  const accept = (index: number) => {
    const suggestion = suggestions[index];
    if (!suggestion) return;
    write([...entries, formatAddressEntry(suggestion.name, suggestion.email)], "");
    setActiveIdx(0);
    setDismissed(false);
  };

  const removeAt = (index: number) =>
    write(
      entries.filter((_, i) => i !== index),
      token,
    );

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (open) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        accept(active);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(true);
        return;
      }
    }
    if ((e.key === "Enter" || e.key === "Tab") && token.trim()) {
      if (e.key === "Enter") e.preventDefault();
      setEditing(null);
      return;
    }
    if (e.key === "Backspace" && token.length === 0 && entries.length > 0) {
      e.preventDefault();
      removeAt(entries.length - 1);
    }
  };

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => toast.success(`Copied ${text}`),
      () => toast.error("Couldn't copy the address"),
    );
  };

  const editAt = (index: number) => {
    const others = entries.filter((_, i) => i !== index);
    write(others, entries[index]);
    inputRef.current?.focus();
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!text.includes(",") && !text.includes(";")) return;
    e.preventDefault();
    const { selectionStart, selectionEnd } = e.currentTarget;
    const pasted = addressInput(
      token.slice(0, selectionStart ?? token.length) +
        text +
        token.slice(selectionEnd ?? token.length),
    );
    write([...entries, ...pasted.entries, ...splitAddressList(pasted.token)], "");
  };

  return (
    <span
      className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1 py-0.5"
      data-ac-open={open ? "true" : "false"}
    >
      {withOccurrenceKeys(entries, (entry) => entry).map(({ item: entry, index: i, key }) => {
        const { name, email } = parseAddressEntry(entry);
        const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
        return (
          <ContextMenu key={key}>
            <ContextMenuTrigger
              render={
                <span
                  tabIndex={0}
                  title={name ? `${name} <${email}>` : email}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
                      e.preventDefault();
                      copy(email);
                    } else if (e.key === "Backspace" || e.key === "Delete") {
                      e.preventDefault();
                      removeAt(i);
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      editAt(i);
                    }
                  }}
                  onCopy={(e) => {
                    e.preventDefault();
                    e.clipboardData.setData("text/plain", email);
                    toast.success(`Copied ${email}`);
                  }}
                  onDoubleClick={() => editAt(i)}
                  className={cn(
                    chipVariants({ size: "sm", variant: valid ? "active" : "destructive" }),
                    "cursor-default gap-1 pr-1 focus:bg-accent-surface",
                  )}
                />
              }
            >
              <span className="min-w-0 truncate">{name || email}</span>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Remove ${email}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => removeAt(i)}
                className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              >
                <XIcon className="size-3" />
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onClick={() => copy(email)}>Copy address</ContextMenuItem>
              {name ? (
                <ContextMenuItem onClick={() => copy(formatAddressEntry(name, email))}>
                  Copy name and address
                </ContextMenuItem>
              ) : null}
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => editAt(i)}>Edit</ContextMenuItem>
              <ContextMenuItem variant="destructive" onClick={() => removeAt(i)}>
                Remove
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        );
      })}
      <input
        ref={(el) => {
          inputRef.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        value={token}
        onChange={(e) => {
          const next = addressInput(e.target.value);
          write([...entries, ...next.entries], next.token);
          setDismissed(false);
          setActiveIdx(0);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setEditing(null);
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder={entries.length === 0 ? placeholder : undefined}
        aria-label={ariaLabel}
        autoComplete="off"
        spellCheck={false}
        className="h-6 min-w-24 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
      />
      <Popover open={open} modal={false}>
        <PopoverPopup
          anchor={inputRef}
          align="start"
          padding="none"
          initialFocus={false}
          finalFocus={false}
          role="listbox"
          aria-label="Suggested contacts"
          className="w-(--anchor-width) min-w-64"
        >
          <div className="p-(--menu-inset)">
            {suggestions.map((suggestion, i) => (
              <button
                key={suggestion.email}
                type="button"
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(i);
                }}
                onMouseEnter={() => setActiveIdx(i)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left",
                  i === active && "bg-row-highlight",
                )}
              >
                <SenderAvatar name={suggestion.name} email={suggestion.email} size="sm" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium text-foreground">
                    {suggestion.name || suggestion.email}
                  </span>
                  {suggestion.name ? (
                    <span className="truncate text-xs text-muted-foreground">
                      {suggestion.email}
                    </span>
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        </PopoverPopup>
      </Popover>
    </span>
  );
});
