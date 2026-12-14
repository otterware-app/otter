import { cn } from "@otter/ui/lib/utils";
import { chipVariants } from "@otter/ui/components/chip";

export const FIELD =
  "h-7.5 w-full min-w-0 rounded-xl border border-input bg-canvas px-2.5 text-sm text-foreground shadow-xs/5 outline-none placeholder:text-placeholder focus-visible:border-focus-ring focus-visible:ring-[3px] focus-visible:ring-focus-ring/24 dark:bg-input/32 margin:shadow-none";

export function chipClass(active: boolean) {
  return cn(
    chipVariants({ size: "sm", variant: active ? "active" : "outline" }),
    "cursor-pointer",
    !active && "border-border/60 hover:bg-accent-surface/60 hover:text-foreground",
  );
}
