import type * as React from "react";

import { cn } from "../lib/utils";

/** A key, or a shortcut written out (⌘K). */
function Kbd({
  className,
  variant = "key",
  ...props
}: React.ComponentProps<"kbd"> & { variant?: "key" | "inline" }) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex select-none items-center justify-center gap-1 font-sans text-xs text-muted-foreground",
        variant === "inline"
          ? "shrink-0 font-medium tabular-nums whitespace-nowrap empty:hidden"
          : "h-5 min-w-5 rounded-md bg-muted px-1",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
