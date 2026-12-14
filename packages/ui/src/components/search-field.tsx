import { SearchIcon, XIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { IconButton } from "./button";

const sizes = {
  sm: "h-7 text-body",
  default: "h-8 text-sm",
  lg: "h-9 text-sm",
  menu: "mx-(--menu-inset) mt-(--menu-inset) h-9 shrink-0 rounded-xl text-body",
};

export function SearchField({
  size = "default",
  sidebar = false,
  className,
  clearLabel = "Clear search",
  onClear,
  children,
  ...props
}: Omit<ComponentProps<"input">, "size"> & {
  "aria-label": string;
  size?: keyof typeof sizes;
  sidebar?: boolean;
  clearLabel?: string;
  onClear?: () => void;
}) {
  return (
    <div
      data-slot="search-field"
      className={cn(
        "search-field flex min-w-0 items-center gap-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-focus-ring",
        sidebar ? "text-sidebar-muted-foreground" : "text-muted-foreground",
        sizes[size],
        onClear || children ? "pe-1" : "pe-3",
        className,
      )}
    >
      <label className="flex h-full min-w-0 flex-1 items-center gap-2 ps-3">
        <SearchIcon aria-hidden className={cn("shrink-0", size === "sm" ? "size-3.5" : "size-4")} />
        <input
          data-slot="search-input"
          className={cn(
            "h-full min-w-0 flex-1 bg-transparent outline-none",
            sidebar
              ? "text-sidebar-foreground placeholder:text-sidebar-muted-foreground"
              : "text-foreground placeholder:text-muted-foreground",
            onClear && "[&::-webkit-search-cancel-button]:hidden",
          )}
          {...props}
        />
      </label>
      {onClear ? (
        <IconButton
          label={clearLabel}
          size="icon-xs"
          className={cn(
            "rounded-pill",
            sidebar &&
              "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
          onClick={onClear}
        >
          <XIcon />
        </IconButton>
      ) : null}
      {children}
    </div>
  );
}
