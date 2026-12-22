import * as S from "effect/Schema";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import {
  addRecipients,
  completeEmail,
  suggestPeople,
  type Recipients,
} from "@otter/shared/drive-sharing";
import { peopleResponseSchema, type Sharing } from "@otter/contracts/drive";
import { api } from "#/lib/api";
import { cn } from "@/lib/utils";
import { UserAvatar } from "./folder-mark";

const readPeopleResponse = S.decodeUnknownSync(peopleResponseSchema);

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
    queryKey: ["people", query],
    queryFn: async () =>
      readPeopleResponse(await api(`/api/v1/people?q=${encodeURIComponent(query)}`)).data,
    enabled: focused && Boolean(query),
    staleTime: 60_000,
  });
  const suggestions = suggestPeople(people.data ?? [], sharing, emails);
  const showSuggestions = focused && Boolean(query) && suggestions.length > 0;
  const active = Math.min(highlight, suggestions.length - 1);

  useEffect(() => inputRef.current?.focus(), []);

  function add(values: string[]) {
    onChange(addRecipients(emails, values));
    setHighlight(0);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && showSuggestions) {
      event.preventDefault();
      setHighlight((active + 1) % suggestions.length);
    } else if (event.key === "ArrowUp" && showSuggestions) {
      event.preventDefault();
      setHighlight((active - 1 + suggestions.length) % suggestions.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (showSuggestions) add([suggestions[active]!.email]);
      else if (text.trim()) add([text]);
      else if (emails.length) onSubmit();
    } else if ((event.key === "," || event.key === " ") && text.trim()) {
      event.preventDefault();
      add([text]);
    } else if (event.key === "Backspace" && !text && emails.length) {
      onChange({ ...value, emails: emails.slice(0, -1) });
    } else if (event.key === "Escape" && (text || showSuggestions)) {
      // Clear the field before Escape closes the dialog.
      event.stopPropagation();
      onChange({ emails, draft: "" });
      setFocused(false);
    }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <div
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            inputRef.current?.focus();
          }
        }}
        className={cn(
          "flex min-h-9 w-full cursor-text flex-wrap items-center gap-1 rounded-lg border border-border/70 bg-surface-raised/60 px-1.5 py-1",
          focused && "border-focus-ring/60 bg-canvas ring-[3px] ring-focus-ring/16",
          invalid && "border-destructive/36",
        )}
      >
        {emails.map((email) => (
          <span
            key={email}
            className="flex h-6 max-w-full items-center gap-1 rounded-full bg-accent-surface ps-2 pe-1 text-[13px] text-foreground"
          >
            <span className="truncate">{email}</span>
            <button
              type="button"
              aria-label={`Remove ${email}`}
              disabled={disabled}
              onClick={() =>
                onChange({ ...value, emails: emails.filter((address) => address !== email) })
              }
              className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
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
          onChange={(event) => {
            onChange({ emails, draft: event.target.value });
            setHighlight(0);
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (/[\s,;]/.test(pasted.trim())) {
              event.preventDefault();
              add(pasted.split(/[\s,;]+/));
            }
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (completeEmail(text)) add([text]);
          }}
          className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm text-foreground outline-none placeholder:text-placeholder"
        />
      </div>
      {invalid ? (
        <p role="alert" className="mt-1 text-xs text-destructive-foreground">
          {`“${invalid}” isn’t an email address`}
        </p>
      ) : null}
      {showSuggestions ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          className="dropdown-glass absolute inset-x-0 top-[calc(100%+4px)] z-10 rounded-xl p-1.5 shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)]"
        >
          {suggestions.map((person, index) => (
            <li
              key={person.email}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setHighlight(index)}
              onClick={() => add([person.email])}
              className={cn(
                "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5",
                index === active && "bg-foreground/[0.07]",
              )}
            >
              <UserAvatar user={person} className="size-6 text-[9px]" />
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
