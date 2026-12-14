import { useRef } from "react";
import { SearchField } from "@otter/ui/components/search-field";

export function DirectorySearch({
  label,
  placeholder,
  query,
  onChange,
  onOpen,
  onResetFilter,
}: {
  label: string;
  placeholder: string;
  query: string;
  onChange(query: string): void;
  onOpen?(): void;
  onResetFilter?(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const escape = query ? () => onChange("") : onResetFilter;
  return (
    <SearchField
      size="lg"
      className="flex-1"
      ref={input}
      data-own-escape={escape ? "" : undefined}
      aria-label={label}
      placeholder={placeholder}
      value={query}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && escape) {
          event.preventDefault();
          event.stopPropagation();
          escape();
        } else if (event.key === "Enter" && onOpen) {
          event.preventDefault();
          onOpen();
        }
      }}
      onClear={
        query
          ? () => {
              onChange("");
              input.current?.focus();
            }
          : undefined
      }
    />
  );
}
