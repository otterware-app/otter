import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import {
  addRecipients,
  completeEmail,
  suggestPeople,
  type Recipients,
} from "@otter/shared/drive-sharing";
import { cn } from "@otter/ui/lib/utils";
import { driveApi, type Sharing } from "../shared/api";
import { Avatar } from "./drive-mark";

export function PeopleInput({
  value,
  onChange,
  sharing,
  disabled,
  onSubmit,
}: {
  value: Recipients;
  onChange: (next: Recipients) => void;
  sharing: Sharing;
  disabled: boolean;
  onSubmit: () => void;
}) {
  const { emails, draft: text, invalid } = value;
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const query = text.trim().toLowerCase();
  const people = useQuery({
    queryKey: ["otter-drive", "people", query],
    queryFn: () => driveApi.people(query),
    enabled: focused && query !== "",
    staleTime: 60_000,
    retry: false,
  });
  const suggestions = suggestPeople(people.data ?? [], sharing, emails);
  const showSuggestions = focused && query !== "" && suggestions.length > 0;
  const active = Math.min(highlight, suggestions.length - 1);

  useEffect(() => inputRef.current?.focus(), []);
  const clearing = Boolean(text || showSuggestions);
  useEffect(() => {
    if (!clearing) return;
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || document.activeElement !== inputRef.current) return;
      e.stopPropagation();
      onChange({ emails, draft: "" });
      setFocused(false);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [clearing, emails, onChange]);

  const add = (values: string[]) => {
    onChange(addRecipients(emails, values));
    setHighlight(0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" && showSuggestions) {
      e.preventDefault();
      setHighlight((active + 1) % suggestions.length);
    } else if (e.key === "ArrowUp" && showSuggestions) {
      e.preventDefault();
      setHighlight((active - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (showSuggestions) add([suggestions[active]!.email]);
      else if (text.trim()) add([text]);
      else if (emails.length) onSubmit();
    } else if ((e.key === "," || e.key === " ") && text.trim()) {
      e.preventDefault();
      add([text]);
    } else if (e.key === "Backspace" && !text && emails.length) {
      onChange({ ...value, emails: emails.slice(0, -1) });
    }
  };

  return (
    <div className="relative min-w-0 flex-1">
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className={cn(
          "flex min-h-8 w-full cursor-text flex-wrap items-center gap-1 rounded-lg border border-border px-1.5 py-0.5",
          focused && "ring-2 ring-focus-ring",
          invalid && "border-destructive",
        )}
      >
        {emails.map((email) => (
          <span
            key={email}
            className="flex h-6 max-w-full items-center gap-1 rounded-pill bg-muted ps-2 pe-1 text-body text-foreground"
          >
            <span className="truncate">{email}</span>
            <button
              type="button"
              aria-label={`Remove ${email}`}
              disabled={disabled}
              onClick={() =>
                onChange({ ...value, emails: emails.filter((address) => address !== email) })
              }
              className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          value={text}
          disabled={disabled}
          placeholder={emails.length ? "" : "Add people by email"}
          aria-label="Add people by email"
          aria-invalid={invalid ? true : undefined}
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls={listId}
          aria-activedescendant={showSuggestions ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            onChange({ emails, draft: e.target.value });
            setHighlight(0);
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (/[\s,;]/.test(pasted.trim())) {
              e.preventDefault();
              add(pasted.split(/[\s,;]+/));
            }
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (completeEmail(text)) add([text]);
          }}
          className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      {invalid ? (
        <p role="alert" className="mt-1 text-xs text-destructive-foreground">
          {`“${invalid}” isn't an email address`}
        </p>
      ) : null}
      {showSuggestions ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          className="dropdown-glass absolute inset-x-0 top-[calc(100%+4px)] z-10 rounded-3xl p-(--menu-inset) shadow-overlay"
        >
          {suggestions.map((person, i) => (
            <li
              key={person.email}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setHighlight(i)}
              onClick={() => add([person.email])}
              className={cn(
                "flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1.5",
                i === active && "bg-primary/15 margin:bg-accent-surface",
              )}
            >
              <Avatar person={person} className="size-6 text-3xs" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">
                  {person.name || person.email}
                </span>
                {person.name ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {person.email}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
