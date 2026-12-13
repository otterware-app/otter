import { ChevronDownIcon } from "lucide-react";
import { keyboardOnlyFocus } from "@otter/ui/components/dropdown-menu";

export const COMPOSER_CONTROL =
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border border-transparent outline-none hover:bg-accent-surface data-popup-open:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-canvas disabled:pointer-events-none disabled:opacity-64 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:-mx-0.5 [&_svg[data-composer-control-icon]]:mx-0 h-7 gap-1.5 px-2.5 text-sm font-normal text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground hover:text-foreground [&_svg:not([class*='size-'])]:size-4";

export function ComposerControlChevron() {
  return (
    <ChevronDownIcon
      aria-hidden
      className="size-3 shrink-0 text-icon-muted"
      data-composer-control-chevron
      strokeWidth={2.25}
    />
  );
}

export function closeFocus(returnFocus?: () => void) {
  if (!returnFocus) return keyboardOnlyFocus;
  return () => {
    returnFocus();
    return false;
  };
}
