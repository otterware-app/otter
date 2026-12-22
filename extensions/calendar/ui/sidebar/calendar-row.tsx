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

function useRowActions(
  { key, on }: ListedCalendar | Person,
  { groupId, keys, canChoose }: { groupId: string; keys: string[]; canChoose: boolean },
) {
  const { colors } = useCalendarPreferences();
  const show = () => setShown({ [key]: true, [groupKey(groupId)]: true });
  return {
    pickedColor: colors[key] ?? null,
    pickColor: (hex: string | null) => {
      const { [key]: _, ...rest } = colors;
      setCalendarPreference("colors", hex ? { ...rest, [key]: hex } : rest);
    },
    toggle: () => (on ? setShown({ [key]: false }) : show()),
    showOnly: () =>
      setShown({
        ...Object.fromEntries(keys.map((k) => [k, false])),
        [key]: true,
        [groupKey(groupId)]: true,
      }),
    makeDefault: () => {
      if (!canChoose) return;
      setCalendarPreference("defaultCalendar", key);
      if (!on) show();
    },
  };
}

function Swatch({
  color,
  on,
  isDefault,
  readOnly,
}: {
  color: string;
  on: boolean;
  isDefault: boolean;
  readOnly: boolean;
}) {
  return (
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
}

const toggleLabel = (on: boolean) => (on ? "Hide calendar" : "Show calendar");

function EyeButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  const Icon = on ? EyeIcon : EyeOffIcon;
  return (
    <HintTooltip label={toggleLabel(on)}>
      <button
        type="button"
        aria-pressed={on}
        aria-label={toggleLabel(on)}
        onClick={onClick}
        className={cn(
          "mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-none transition-opacity hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring",
          on && "opacity-0 group-hover:opacity-100",
        )}
      >
        <Icon className="size-3.5" />
      </button>
    </HintTooltip>
  );
}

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
  const mine = "info" in item ? item : null;
  const { name } = "info" in item ? item.info : item;
  const canChoose = mine !== null && canBeDefault(mine);
  const actions = useRowActions(item, { groupId, keys, canChoose });
  const isDefault = key === defaultKey;
  const nameProps = mine
    ? { "aria-expanded": open, onClick: () => setAgenda(open ? null : key) }
    : { "aria-pressed": on, onClick: actions.toggle };
  const swatch = (
    <Swatch color={color} on={on} isDefault={isDefault} readOnly={mine?.info.writable === false} />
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
        {canChoose ? (
          <HintTooltip label={isDefault ? "Default calendar" : "Make default"}>
            <button
              type="button"
              aria-label="Make default"
              aria-pressed={isDefault}
              onClick={actions.makeDefault}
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
          title={"email" in item ? item.email : undefined}
          {...nameProps}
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
        <EyeButton on={on} onClick={actions.toggle} />
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-56">
        <ColorMenu color={color} picked={actions.pickedColor} onColor={actions.pickColor} />
        <ContextMenuSeparator />
        {mine ? (
          <ContextMenuItem
            icon={<SquareDotIcon />}
            disabled={!canChoose || isDefault}
            onClick={actions.makeDefault}
          >
            Make default calendar
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem icon={<EyeIcon />} onClick={actions.showOnly}>
          Show only this calendar
        </ContextMenuItem>
        <ContextMenuItem icon={on ? <EyeOffIcon /> : <EyeIcon />} onClick={actions.toggle}>
          {toggleLabel(on)}
        </ContextMenuItem>
        {"email" in item ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={<UserMinusIcon />}
              onClick={() => removeFromTeam(groupId, item.email)}
            >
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
