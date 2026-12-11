import { Fragment, useState, type ReactNode } from "react";
import {
  BookmarkPlusIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  PlusIcon,
  RssIcon,
  SquareDotIcon,
  Trash2Icon,
  Undo2Icon,
  UserMinusIcon,
  XIcon,
} from "lucide-react";
import { SidebarSection, SidebarSectionAction, SidebarBody } from "@otter/ui/components/sidebar";
import { useAccounts } from "@otter/client/mail/hooks";
import { useCalendar } from "./calendar-store";
import { setCalendarPreference, useCalendarPreferences, type Teammate } from "./preferences";
import { addTeam, removeFromTeam, removeTeam, renameTeam } from "./teams";
import {
  canBeDefault,
  defaultCalendarOf,
  groupKey,
  setShown,
  useCalendars,
  type CalendarGroup,
  type Person,
} from "./calendars";
import {
  addDays,
  dayKey,
  isWeekend,
  sameDay,
  startOfMonth,
  startOfWeek,
  visibleDays,
  weekNumber,
  weekStart,
  type CalendarMode,
} from "./dates";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { IconButton } from "@otter/ui/components/button";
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

function MiniMonth({ mode }: { mode: CalendarMode }) {
  const date = useCalendar((s) => s.date);
  const free = useCalendar((s) => s.free);
  const peek = useCalendar((s) => s.peek);
  const goTo = useCalendar((s) => s.goTo);
  const [shown, setShown] = useState(() => startOfMonth(date));
  const [lastDate, setLastDate] = useState(date);
  if (lastDate !== date) {
    setLastDate(date);
    setShown(startOfMonth(date));
  }
  const { weekStart: weekStartPref, showWeekends, showWeekNumbers } = useCalendarPreferences();
  const firstWeekday = weekStart(weekStartPref);
  const weekends = showWeekends || mode === "day";
  const inView = peek
    ? visibleDays(mode, peek, true, weekends, firstWeekday)
    : visibleDays(mode, date, free, weekends, firstWeekday);
  const viewFrom = inView[0].getTime();
  const viewTo = inView[inView.length - 1].getTime();
  const today = new Date();
  const month = (by: number) => setShown(new Date(shown.getFullYear(), shown.getMonth() + by, 1));
  const awayFromToday =
    shown.getFullYear() !== today.getFullYear() || shown.getMonth() !== today.getMonth();
  return (
    <div className="px-(--sidebar-content-inset) pb-2">
      <div className="flex h-7 items-center pl-(--sidebar-row-content-inset) pr-0.5">
        <span className="flex-1 text-body font-medium text-sidebar-foreground">
          {shown.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </span>
        {/* Off today's month, a way back to it (and the view to today). */}
        {awayFromToday ? (
          <MonthStep
            label="Back to today"
            onClick={() => {
              setShown(startOfMonth(today));
              goTo(today);
            }}
          >
            <Undo2Icon className="size-3.5" />
          </MonthStep>
        ) : null}
        <MonthStep label="Previous month" onClick={() => month(-1)}>
          <ChevronUpIcon className="size-3.5" />
        </MonthStep>
        <MonthStep label="Next month" onClick={() => month(1)}>
          <ChevronDownIcon className="size-3.5" />
        </MonthStep>
      </div>
      <MonthDays
        month={shown}
        firstWeekday={firstWeekday}
        weekNumbers={showWeekNumbers}
        onPick={goTo}
        inView={(day) => mode !== "month" && day.getTime() >= viewFrom && day.getTime() <= viewTo}
      />
    </div>
  );
}

const noDays = () => false;

/**
 * A month's six weeks, as the sidebar draws them. `inView` is the main view's band; the menu bar
 * picks a day (`selected`, the one day the grid tabs to) and adds event dots and shaded weekends.
 */
export function MonthDays({
  month,
  firstWeekday,
  weekNumbers,
  onPick,
  inView = noDays,
  selected,
  dots,
  shadeWeekends = false,
}: {
  month: Date;
  firstWeekday: number;
  weekNumbers: boolean;
  onPick: (day: Date) => void;
  inView?: (day: Date) => boolean;
  selected?: Date;
  dots?: (day: Date) => string[];
  shadeWeekends?: boolean;
}) {
  const first = startOfWeek(month, firstWeekday);
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const today = new Date();
  const columns = weekNumbers ? "grid-cols-[22px_repeat(7,minmax(0,1fr))]" : "grid-cols-7";
  return (
    <div className="relative">
      {shadeWeekends ? (
        <div aria-hidden className={cn("pointer-events-none absolute inset-0 grid", columns)}>
          {weekNumbers ? <span /> : null}
          {days.slice(0, 7).map((d) => (
            <span
              key={d.getDay()}
              className={cn(isWeekend(d) && "rounded-md bg-foreground/[0.025]")}
            />
          ))}
        </div>
      ) : null}
      <div className={cn("relative grid text-center", columns)}>
        {weekNumbers ? <span aria-hidden /> : null}
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()} className="py-1 text-3xs text-sidebar-muted-foreground">
            {d.toLocaleDateString(undefined, { weekday: "narrow" })}
          </span>
        ))}
        {days.map((d, i) => {
          const isToday = sameDay(d, today);
          const viewed = inView(d);
          const picked = !!selected && sameDay(d, selected);
          const outside = d.getMonth() !== month.getMonth();
          // The days in view are one band per row, rounded where it starts and ends.
          const col = i % 7;
          const opens = viewed && (col === 0 || !inView(days[i - 1]!));
          const closes = viewed && (col === 6 || !inView(days[i + 1]!));
          const week = weekNumbers && col === 0 ? weekNumber(d, firstWeekday) : null;
          const marks = dots?.(d).slice(0, 3) ?? [];
          return (
            <Fragment key={d.getTime()}>
              {week !== null ? (
                <button
                  type="button"
                  onClick={() => onPick(d)}
                  tabIndex={selected ? -1 : undefined}
                  title={`Week ${week}`}
                  aria-label={`Week ${week}`}
                  className="my-px mr-0.5 flex h-[26px] cursor-pointer items-center justify-center rounded-md text-3xs tabular-nums text-sidebar-muted-foreground/55 outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {week}
                </button>
              ) : null}
              <div
                className={cn(
                  "my-px flex h-[26px] items-center justify-center",
                  viewed && "bg-sidebar-row-selected",
                  opens && "rounded-l-md",
                  closes && "rounded-r-md",
                )}
              >
                <button
                  type="button"
                  data-day={dayKey(d)}
                  tabIndex={selected ? (picked ? 0 : -1) : undefined}
                  aria-pressed={selected ? picked : undefined}
                  aria-current={isToday ? "date" : undefined}
                  aria-label={d.toLocaleDateString(undefined, { dateStyle: "full" })}
                  onClick={() => onPick(d)}
                  className={cn(
                    "relative flex h-[26px] w-full max-w-[26px] cursor-pointer items-center justify-center rounded-md text-2xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                    isToday
                      ? "bg-calendar-today font-medium text-white"
                      : picked
                        ? "bg-sidebar-row-selected font-medium text-sidebar-foreground"
                        : viewed
                          ? "text-sidebar-foreground"
                          : outside
                            ? "text-sidebar-muted-foreground/50 hover:bg-sidebar-row-hover"
                            : "text-sidebar-foreground hover:bg-sidebar-row-hover",
                  )}
                >
                  {d.getDate()}
                  {marks.length ? (
                    <span aria-hidden className="absolute bottom-[3px] flex gap-[2px]">
                      {marks.map((color, at) => (
                        <span
                          // oxlint-disable-next-line react/no-array-index-key -- Two events can share a color.
                          key={at}
                          className={cn("size-[3px] rounded-full", isToday && "bg-white/85")}
                          style={isToday ? undefined : { background: color }}
                        />
                      ))}
                    </span>
                  ) : null}
                </button>
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

export function MonthStep({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      label={label}
      size="icon-xs"
      onClick={onClick}
      className="rounded-md hover:bg-sidebar-row-hover"
    >
      {children}
    </IconButton>
  );
}

function initials(name: string) {
  return (name.match(/\b\p{L}/gu) ?? [name[0] ?? "?"]).slice(0, 2).join("").toUpperCase();
}

/** Who ⌘P is showing for now: gone with Esc, or kept as a team. */
function LookingAt({ people, onSave }: { people: Person[]; onSave: () => void }) {
  const clearTeam = useCalendar((s) => s.clearTeam);
  if (!people.length) return null;
  return (
    <div className="mt-4">
      <div className="flex h-7 items-center px-(--sidebar-row-content-inset) text-xs font-medium text-sidebar-muted-foreground">
        Team calendars
      </div>
      <div className="relative rounded-lg bg-sidebar-row-selected py-0.5">
        {people.map((person) => (
          <div
            key={person.key}
            title={person.email}
            className="flex h-7 items-center gap-2 px-(--sidebar-row-content-inset) text-body font-medium text-sidebar-foreground"
          >
            <span
              aria-hidden
              className="flex size-4 shrink-0 items-center justify-center rounded-full bg-sidebar-muted-foreground/45 text-4xs font-semibold text-sidebar-foreground"
              style={{ boxShadow: `0 0 0 1.5px ${person.color}` }}
            >
              {initials(person.name)}
            </span>
            <span className="min-w-0 flex-1 truncate">{person.name}</span>
          </div>
        ))}
        <button
          type="button"
          onClick={onSave}
          className="flex h-7 w-full cursor-pointer items-center gap-2 px-(--sidebar-row-content-inset) text-body text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <BookmarkPlusIcon className="size-4 shrink-0" />
          Save as team
        </button>
        <HintTooltip label="Hide teammates" hint="Esc">
          <button
            type="button"
            aria-label="Hide teammates"
            onClick={clearTeam}
            className="absolute -right-1.5 -top-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-sidebar-row-hover text-sidebar-muted-foreground shadow-[0_0_0_2px_var(--sidebar-surface)] outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <XIcon className="size-3" />
          </button>
        </HintTooltip>
      </div>
    </div>
  );
}

/** A team being named: a new one (with the people ⌘P is showing, when saved from there), or one renamed. */
type Naming = { id: string | null; name: string; members?: Teammate[] };

/** Every account's calendars, its mail on or not. */
export function CalendarSidebar({ mode }: { mode: CalendarMode }) {
  const accounts = useAccounts().data ?? [];
  const agenda = useCalendar((s) => s.agenda);
  const setAgenda = useCalendar((s) => s.setAgenda);
  const setPicking = useCalendar((s) => s.setPicking);
  const looking = useCalendar((s) => s.team);
  const { groups, visible, keys, lookingAt } = useCalendars(accounts);
  const { defaultCalendar: chosen, colors } = useCalendarPreferences();
  const target = defaultCalendarOf(visible, chosen);
  const defaultKey = target && canBeDefault(target) ? target.key : undefined;
  const [naming, setNaming] = useState<Naming | null>(null);

  // Showing one calendar of a hidden group shows the group again.
  const show = (group: CalendarGroup, key: string) =>
    setShown({ [key]: true, [groupKey(group.id)]: true });
  const toggle = (group: CalendarGroup, key: string, on: boolean) =>
    on ? setShown({ [key]: false }) : show(group, key);
  const showOnly = (group: CalendarGroup, key: string) =>
    setShown({
      ...Object.fromEntries(keys.map((k) => [k, false])),
      [key]: true,
      [groupKey(group.id)]: true,
    });
  const rowProps = (group: CalendarGroup, key: string, on: boolean) => ({
    on,
    onToggle: () => toggle(group, key, on),
    onShowOnly: () => showOnly(group, key),
    picked: colors[key] ?? null,
    onColor: (hex: string | null) => {
      const { [key]: _, ...rest } = colors;
      setCalendarPreference("colors", hex ? { ...rest, [key]: hex } : rest);
    },
  });

  const name = naming?.name.trim() ?? "";
  const confirmName = () => {
    if (!naming || !name) return;
    if (naming.id) renameTeam(naming.id, name);
    else if (naming.members) {
      addTeam(name, naming.members);
      useCalendar.getState().clearTeam();
    } else setPicking({ teamId: addTeam(name) });
    setNaming(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-2">
      <MiniMonth mode={mode} />
      <SidebarBody>
        <LookingAt
          people={lookingAt}
          onSave={() => setNaming({ id: null, name: "", members: looking })}
        />
        {/* Teams, then each mailbox's calendars under its name, as Notion Calendar lists accounts. */}
        {groups.map((group) => (
          <SidebarSection
            key={group.id}
            title={group.title}
            action={
              <GroupActions
                group={group}
                onAdd={() => setPicking({ teamId: group.id })}
                onRename={() => setNaming({ id: group.id, name: group.title })}
                onNew={() => setNaming({ id: null, name: "" })}
              />
            }
          >
            {group.kind === "mailbox" ? (
              group.calendars.map((calendar) => (
                <CalendarRow
                  key={calendar.key}
                  name={calendar.info.name}
                  color={calendar.color}
                  readOnly={!calendar.info.writable}
                  open={agenda === calendar.key}
                  onOpen={() => setAgenda(agenda === calendar.key ? null : calendar.key)}
                  defaultable={{
                    isDefault: calendar.key === defaultKey,
                    can: canBeDefault(calendar),
                    onMakeDefault: () => {
                      setCalendarPreference("defaultCalendar", calendar.key);
                      if (!calendar.on) show(group, calendar.key);
                    },
                  }}
                  {...rowProps(group, calendar.key, calendar.on)}
                />
              ))
            ) : group.people.length ? (
              group.people.map((person) => (
                <CalendarRow
                  key={person.key}
                  name={person.name}
                  title={person.email}
                  color={person.color}
                  onRemove={() => removeFromTeam(group.id, person.email)}
                  {...rowProps(group, person.key, person.on)}
                />
              ))
            ) : (
              <button
                type="button"
                onClick={() => setPicking({ teamId: group.id })}
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-(--sidebar-row-content-inset) text-body text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <PlusIcon className="size-3.5" />
                Add someone
              </button>
            )}
          </SidebarSection>
        ))}
      </SidebarBody>
      <Dialog
        open={naming != null}
        onOpenChange={(open) => {
          if (!open) setNaming(null);
        }}
        title={naming?.id ? "Rename team" : "New team"}
        confirmLabel={naming?.id ? "Rename" : "Create"}
        confirmDisabled={!name}
        onConfirm={confirmName}
      >
        <Field label="Name" orientation="vertical">
          <Input
            value={naming?.name ?? ""}
            onChange={(e) => setNaming((n) => n && { ...n, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                confirmName();
              }
            }}
            placeholder="e.g. Design"
            autoFocus
          />
        </Field>
      </Dialog>
    </div>
  );
}

function GroupActions({
  group,
  onAdd,
  onRename,
  onNew,
}: {
  group: CalendarGroup;
  onAdd: () => void;
  onRename: () => void;
  onNew: () => void;
}) {
  const label = group.hidden ? `Show ${group.title}` : `Hide ${group.title}`;
  return (
    <span className="flex items-center">
      {group.kind === "team" ? (
        <SidebarSectionAction label={`Add to ${group.title}`} onClick={onAdd} />
      ) : null}
      <HintTooltip label={label}>
        <IconButton
          label={label}
          size="icon-xs"
          aria-pressed={!group.hidden}
          onClick={() => setShown({ [groupKey(group.id)]: group.hidden })}
          className="hover:bg-sidebar-row-hover"
        >
          {group.hidden ? <EyeOffIcon className="size-3.5" /> : <EyeIcon className="size-3.5" />}
        </IconButton>
      </HintTooltip>
      {group.kind === "team" ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <IconButton
                label={`${group.title} options`}
                size="icon-xs"
                className="hover:bg-sidebar-row-hover"
              />
            }
          >
            <EllipsisIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-48">
            <DropdownMenuItem icon={<PlusIcon />} onClick={onAdd}>
              Add someone…
            </DropdownMenuItem>
            <DropdownMenuItem icon={<PencilIcon />} onClick={onRename}>
              Rename…
            </DropdownMenuItem>
            <DropdownMenuItem icon={<PlusIcon />} onClick={onNew}>
              New team…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              icon={<Trash2Icon />}
              variant="destructive"
              onClick={() => removeTeam(group.team.id)}
            >
              Delete team
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </span>
  );
}

/** A calendar of a mailbox's, or a person's on a team: the square, the name, the eye. */
function CalendarRow({
  name,
  title,
  color,
  readOnly = false,
  on,
  open = false,
  onOpen,
  defaultable,
  onToggle,
  picked,
  onColor,
  onShowOnly,
  onRemove,
}: {
  name: string;
  title?: string;
  color: string;
  /** Takes no events: a subscription or someone's busy times. */
  readOnly?: boolean;
  on: boolean;
  open?: boolean;
  /** Its coming events beside the sidebar; without, the name turns it on and off. */
  onOpen?: () => void;
  defaultable?: { isDefault: boolean; can: boolean; onMakeDefault: () => void };
  onToggle: () => void;
  picked: string | null;
  onColor: (hex: string | null) => void;
  onShowOnly: () => void;
  onRemove?: () => void;
}) {
  const isDefault = defaultable?.isDefault ?? false;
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
        {defaultable?.can ? (
          <HintTooltip label={isDefault ? "Default calendar" : "Make default"}>
            <button
              type="button"
              aria-label="Make default"
              aria-pressed={isDefault}
              onClick={defaultable.onMakeDefault}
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
        {defaultable ? (
          <ContextMenuItem
            icon={<SquareDotIcon />}
            disabled={!defaultable.can || isDefault}
            onClick={defaultable.onMakeDefault}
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
