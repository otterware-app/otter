import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

/** Focus goes back to the trigger only after keyboard use: WebKit paints a
 *  restored focus as keyboard focus (a ring) even after a click. */
const keyboardOnlyFocus = (closeType: string) => closeType === "keyboard";

const POPUP_BASE =
  "dropdown-glass z-[130] max-h-(--available-height) min-w-44 origin-(--transform-origin) overflow-y-auto rounded-3xl p-(--menu-inset) text-foreground shadow-overlay outline-none transition-[opacity,scale] ease-drawer motion-reduce:transition-none data-instant:transition-none data-ending-style:duration-dismiss data-ending-style:ease-in data-ending-style:opacity-0 data-starting-style:opacity-0";

const POPUP = cn(
  POPUP_BASE,
  "duration-overlay data-starting-style:scale-97 data-ending-style:scale-99",
);
const SUBMENU = cn(POPUP_BASE, "duration-feedback data-starting-style:scale-x-97");

const SEPARATOR = "mx-2.5 my-1 h-px shrink-0 bg-border/80";

const ROW =
  "relative flex min-h-8 cursor-pointer select-none items-center gap-2.5 rounded-xl px-2.5 py-1 text-body outline-none data-disabled:pointer-events-none data-disabled:opacity-64 data-highlighted:bg-row-highlight [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground";

const DESTRUCTIVE =
  "text-destructive-foreground [&_svg:not([class*='text-'])]:text-destructive-foreground";

type ClassName = { className?: string };
/** Base UI items act on `onClick` (with `closeOnClick`); a DOM `onSelect` would never fire. */
type NoSelect = { onSelect?: never };

const DropdownMenu = MenuPrimitive.Root;

function DropdownMenuTrigger(props: MenuPrimitive.Trigger.Props) {
  return <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

type PositionProps = Pick<
  MenuPrimitive.Positioner.Props,
  "side" | "align" | "sideOffset" | "alignOffset" | "anchor" | "collisionPadding"
>;

/** The popup, positioned against its trigger (or `anchor`). */
function DropdownMenuContent({
  className,
  side,
  align = "start",
  sideOffset = 4,
  alignOffset,
  anchor,
  collisionPadding = 8,
  ...props
}: Omit<MenuPrimitive.Popup.Props, "className"> & ClassName & PositionProps) {
  return (
    <MenuPrimitive.Portal className="popup-layer">
      <MenuPrimitive.Positioner
        className="z-[130] outline-none"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        anchor={anchor}
        collisionPadding={collisionPadding}
      >
        <MenuPrimitive.Popup
          data-slot="dropdown-menu-content"
          finalFocus={keyboardOnlyFocus}
          className={cn(POPUP, className)}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

type ItemExtras = {
  icon?: React.ReactNode;
  /** A shortcut shown at the end of the row (⌘K). */
  accelerator?: string;
  variant?: "default" | "destructive";
};

function DropdownMenuItem({
  className,
  icon,
  accelerator,
  variant = "default",
  children,
  ...props
}: Omit<MenuPrimitive.Item.Props, "className" | "onSelect"> & ClassName & ItemExtras & NoSelect) {
  return (
    <MenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(ROW, variant === "destructive" && DESTRUCTIVE, className)}
      {...props}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {accelerator ? <MenuShortcut>{accelerator}</MenuShortcut> : null}
    </MenuPrimitive.Item>
  );
}

function MenuShortcut({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <Kbd
      variant="inline"
      data-slot="dropdown-menu-shortcut"
      className={cn("ms-auto", className)}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  closeOnClick = true,
  ...props
}: Omit<MenuPrimitive.CheckboxItem.Props, "className" | "onSelect"> & ClassName & NoSelect) {
  return (
    <MenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      closeOnClick={closeOnClick}
      className={cn(ROW, "ps-8", className)}
      {...props}
    >
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <MenuPrimitive.CheckboxItemIndicator>
          <CheckIcon className="size-3.5 text-foreground" />
        </MenuPrimitive.CheckboxItemIndicator>
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </MenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup(props: MenuPrimitive.RadioGroup.Props) {
  return <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
  className,
  children,
  closeOnClick = true,
  ...props
}: Omit<MenuPrimitive.RadioItem.Props, "className" | "onSelect"> & ClassName & NoSelect) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      closeOnClick={closeOnClick}
      className={cn(ROW, "ps-8", className)}
      {...props}
    >
      <span className="absolute start-2.5 flex size-4 items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-3.5 text-foreground" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </MenuPrimitive.RadioItem>
  );
}

function DropdownMenuSeparator({ className }: ClassName) {
  return (
    <MenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(SEPARATOR, className)}
    />
  );
}

function DropdownMenuGroup(props: MenuPrimitive.Group.Props) {
  return <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

/** A heading over the rows that follow; inside a `DropdownMenuGroup` it names the group. */
function DropdownMenuLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dropdown-menu-label"
      className={cn("px-2.5 pt-1.5 pb-1 text-body text-muted-foreground", className)}
      {...props}
    />
  );
}

/** A row that opens a submenu of `children`. `trigger` replaces the row (an icon button). */
function DropdownMenuSub({
  label,
  icon,
  detail,
  trigger,
  inset,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  detail?: string;
  trigger?: React.ReactElement;
  inset?: boolean;
  children: React.ReactNode;
}) {
  return (
    <MenuPrimitive.SubmenuRoot>
      {trigger ? (
        <MenuPrimitive.SubmenuTrigger aria-label={label} render={trigger} />
      ) : (
        <MenuPrimitive.SubmenuTrigger
          data-slot="dropdown-menu-sub-trigger"
          className={cn(ROW, inset && "ps-8", "data-popup-open:bg-row-highlight")}
        >
          {icon}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {detail ? <span className="text-body text-muted-foreground">{detail}</span> : null}
          <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground" />
        </MenuPrimitive.SubmenuTrigger>
      )}
      <MenuPrimitive.Portal className="popup-layer">
        <MenuPrimitive.Positioner
          className="z-[130] outline-none"
          sideOffset={4}
          alignOffset={-8}
          collisionPadding={8}
        >
          <MenuPrimitive.Popup data-slot="dropdown-menu-sub-content" className={SUBMENU}>
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.SubmenuRoot>
  );
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuTrigger,
  MenuShortcut,
  POPUP as menuPopupClassName,
  ROW as menuRowClassName,
  SEPARATOR as menuSeparatorClassName,
  keyboardOnlyFocus,
};
