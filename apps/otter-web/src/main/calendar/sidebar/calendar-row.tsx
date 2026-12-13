import {
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  RssIcon,
  SquareDotIcon,
  Undo2Icon,
  UserMinusIcon,
} from "lucide-react";
import { useCalendar } from "../calendar-store";
import { setCalendarPreference, useCalendarPreferences } from "../preferences";
import { removeFromTeam } from "../teams";
import { canBeDefault, groupKey, setShown, type Person, type ListedCalendar } from "../calendars";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

const CALENDAR_COLORS: { name: string; hex: string }[] = [
  { name: "Red", hex: "#e5484d" },
  { name: "Coral", hex: "#d9776f" },
  { name: "Orange", hex: "#f2834d" },
  { name: "Yellow", hex: "#f0c24d" },
  { name: "Lime", hex: "#bddb6e" },
  { name: "Grass", hex: "#8fd165" },
  { name: "Green", hex: "#6cc78f" },
  { name: "Mint", hex: "#94dcc4" },
  { name: "Blue", hex: "#5ea8e0" },
  { name: "Sapphire", hex: "#4f80e8" },
  { name: "Indigo", hex: "#8e8cf0" },
  { name: "Violet", hex: "#b48ef0" },
  { name: "Purple", hex: "#9b5cf0" },
  { name: "Pink", hex: "#ec8fb5" },
  { name: "Blush", hex: "#d4a5ae" },
  { name: "Brown", hex: "#b07a62" },
  { name: "Gray", hex: "#a3a3a3" },
];

/** A calendar of a mailbox's, or a person's on a team: the square, the name, the eye. */

export function CalendarRow({
  item,
  groupId,
  keys,
  defaultKey,
}: {
  item: ListedCalendar | Person;
  groupId: string;
  keys: string[];
  defaultKey?: string;
}) {
  const { key, color, on } = item;
  const open = useCalendar((s) => s.agenda === key);
  const setAgenda = useCalendar((s) => s.setAgenda);
  const { colors } = useCalendarPreferences();
  const picked = colors[key] ?? null;
  const onColor = (hex: string | null) => {
    const { [key]: _, ...rest } = colors;
    setCalendarPreference("colors", hex ? { ...rest, [key]: hex } : rest);
  };
  const show = () => setShown({ [key]: true, [groupKey(groupId)]: true });
  const onToggle = () => (on ? setShown({ [key]: false }) : show());
  const onShowOnly = () =>
    setShown({
      ...Object.fromEntries(keys.map((k) => [k, false])),
      [key]: true,
      [groupKey(groupId)]: true,
    });
  const name = "info" in item ? item.info.name : item.name;
  const title = "email" in item ? item.email : undefined;
  const onRemove = "email" in item ? () => removeFromTeam(groupId, item.email) : undefined;
  const onOpen = "info" in item ? () => setAgenda(open ? null : key) : undefined;
  const readOnly = "info" in item && !item.info.writable;
  const isDefault = key === defaultKey;
  const canChoose = "info" in item && canBeDefault(item);
  const makeDefault = () => {
    if (!canChoose) return;
    setCalendarPreference("defaultCalendar", key);
    if (!on) show();
  };
  const swatch = (
    <span
      aria-hidden
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center rounded-sm transition-[opacity,outline-color] duration-150",
        !on && "opacity-40",
      )}
      style={{
        background: color,
        outline: `1.5px solid ${isDefault ? color : "transparent"}`,
        outlineOffset: 1.5,
      }}
    >
      {readOnly ? <RssIcon className="size-2.5 text-white" strokeWidth={3} /> : null}
    </span>
  );
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div />}
        className={cn(
          "group flex h-7 w-full items-center rounded-md data-popup-open:bg-sidebar-row-hover",
          open ? "bg-sidebar-row-selected" : "hover:bg-sidebar-row-hover",
        )}
      >
        {/* The square makes it the default, where it can take events. */}
        {canChoose ? (
          <HintTooltip label={isDefault ? "Default calendar" : "Make default"}>
            <button
              type="button"
              aria-label="Make default"
              aria-pressed={isDefault}
              onClick={makeDefault}
              className="ml-[calc(var(--sidebar-row-content-inset)-5px)] flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {swatch}
            </button>
          </HintTooltip>
        ) : (
          <span className="ml-[calc(var(--sidebar-row-content-inset)-5px)] flex size-6 shrink-0 items-center justify-center">
            {swatch}
          </span>
        )}
        <button
          type="button"
          title={title}
          {...(onOpen ? { "aria-expanded": open } : { "aria-pressed": on })}
          onClick={onOpen ?? onToggle}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center rounded-md pl-0.5 text-left text-body font-medium outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              on ? "text-sidebar-foreground" : "text-sidebar-muted-foreground/70",
            )}
          >
            {name}
            {isDefault ? (
              <span className="ml-1.5 font-normal text-sidebar-muted-foreground">Default</span>
            ) : null}
          </span>
        </button>
        <HintTooltip label={on ? "Hide calendar" : "Show calendar"}>
          <button
            type="button"
            aria-pressed={on}
            aria-label={on ? "Hide calendar" : "Show calendar"}
            onClick={onToggle}
            className={cn(
              "mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-none transition-opacity hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring",
              on && "opacity-0 group-hover:opacity-100",
            )}
          >
            {on ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
          </button>
        </HintTooltip>
      </ContextMenuTrigger>
      {/* Notion Calendar's menu, for what Otter does. */}
      <ContextMenuContent className="min-w-56">
        <ColorMenu color={color} picked={picked} onColor={onColor} />
        <ContextMenuSeparator />
        {"info" in item ? (
          <ContextMenuItem
            icon={<SquareDotIcon />}
            disabled={!canChoose || isDefault}
            onClick={makeDefault}
          >
            Make default calendar
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem icon={<EyeIcon />} onClick={onShowOnly}>
          Show only this calendar
        </ContextMenuItem>
        <ContextMenuItem icon={on ? <EyeOffIcon /> : <EyeIcon />} onClick={onToggle}>
          {on ? "Hide calendar" : "Show calendar"}
        </ContextMenuItem>
        {onRemove ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem icon={<UserMinusIcon />} onClick={onRemove}>
              Remove from team
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const dot = (color: string) => (
  <span className="size-3.5 shrink-0 rounded-sm" style={{ background: color }} />
);

function ColorMenu({
  color,
  picked,
  onColor,
}: {
  color: string;
  picked: string | null;
  onColor: (hex: string | null) => void;
}) {
  const named = CALENDAR_COLORS.find((c) => c.hex === picked);
  return (
    <ContextMenuSub label="Color" icon={dot(color)} detail={named?.name}>
      {CALENDAR_COLORS.map((c) => (
        <ContextMenuItem key={c.hex} icon={dot(c.hex)} onClick={() => onColor(c.hex)}>
          <span className="flex items-center justify-between gap-4">
            {c.name}
            {c.hex === picked ? <CheckIcon className="size-3.5 text-foreground" /> : null}
          </span>
        </ContextMenuItem>
      ))}
      {picked ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem icon={<Undo2Icon />} onClick={() => onColor(null)}>
            Its own color
          </ContextMenuItem>
        </>
      ) : null}
    </ContextMenuSub>
  );
}
