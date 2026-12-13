import { useRef } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";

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
    <div className="relative min-w-0 flex-1">
      <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={input}
        data-own-escape={escape ? "" : undefined}
        className="h-9 px-9"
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
      />
      {query ? (
        <IconButton
          label="Clear search"
          size="icon-xs"
          className="absolute end-1.5 top-1/2 -translate-y-1/2"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <XIcon />
        </IconButton>
      ) : null}
    </div>
  );
}
