import { useEffect, useRef, useState } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  PinIcon,
  PlusIcon,
  SettingsIcon,
  TimerIcon,
} from "lucide-react";
import {
  MENU_BAR_HIDE,
  MENU_BAR_OPEN_EVENT,
  MENU_BAR_SET_HEIGHT,
  MENU_BAR_SET_PINNED,
  MENU_BAR_SHOWN,
} from "@otter/contracts";
import { useLatest } from "@otter/client/use-latest";
import { useAccounts } from "@otter/client/mail/hooks";
import { Button, IconButton, buttonVariants } from "@otter/ui/components/button";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  calendarKey,
  useCachedEvent,
  useCalendarActions,
  useCalendarChanges,
  useCalendarEvents,
  useSyncWhileShown,
  type CalEvent,
} from "../calendar/api";
import { AgendaEvent, dayTitle } from "../calendar/agenda";
import { MonthDays, MonthStep } from "../calendar/calendar-sidebar";
import { appApi } from "../app-api";
import { legible } from "../calendar/calendar-view";
import { defaultCalendarOf, useCalendars } from "../calendar/calendars";
import {
  DAY,
  HOUR,
  addDays,
  dayKey,
  monthTitle,
  sameDay,
  startOfDay,
  startOfMonth,
  startOfWeek,
  weekStart,
} from "../calendar/dates";
import { useCalendarPreferences } from "../calendar/preferences";
import { useNow } from "../calendar/time-grid";
import { isTypingTarget } from "../mail/keyboard";
import { EventDetail, NewEventForm } from "./menubar-event";
import { eventGone, screenOnShow, type Screen } from "./screen";
import { TimerRow } from "./timer-row";
import { useCountdown } from "./timer";
import { tellMain } from "./to-main";
import { Tray } from "./tray";

const GRID_DAYS = 42;

/** Each day an event covers, from its first to its last. */
function daysOf(event: CalEvent, from: number, to: number): Date[] {
  const days: Date[] = [];
  for (
    let d = startOfDay(new Date(Math.max(event.startMs, from)));
    d.getTime() < Math.min(event.endMs, to);
    d = addDays(d, 1)
  )
    days.push(d);
  return days;
}

const byStart = (a: CalEvent, b: CalEvent) =>
  Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs || b.endMs - a.endMs;

/** The menu bar's window (Mac): Itsycal's month and agenda, over the calendars the Calendar shows. */
export function MenuBarView() {
  useCalendarChanges();
  useSyncWhileShown();
  const prefs = useCalendarPreferences();
  const { listed, visible } = useCalendars(useAccounts().data ?? []);
  const firstWeekday = weekStart(prefs.weekStart);
  const refs = visible.map((c) => ({
    accountId: c.account.id,
    calendarId: c.info.id,
    writable: c.info.writable,
  }));
  const colors = new Map(listed.map((c) => [c.key, legible(c.color)]));
  const colorOf = (key: string) => colors.get(key) ?? "#8a8a8a";
  const visibleKeys = new Set(visible.map((c) => c.key));
  const keep = (e: CalEvent) =>
    visibleKeys.has(calendarKey(e)) && (prefs.showDeclined || e.response !== "declined");
  const actions = useCalendarActions();
  const countdown = useCountdown();

  const now = useNow();
  const [selected, setSelected] = useState(() => startOfDay(new Date()));
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const [screen, setScreen] = useState<Screen>({ kind: "days" });
  const [pinned, setPinned] = useState(false);
  const [timing, setTiming] = useState(false);

  const gridFrom = startOfWeek(month, firstWeekday).getTime();
  const gridTo = addDays(new Date(gridFrom), GRID_DAYS).getTime();
  const grid = (useCalendarEvents(refs, gridFrom, gridTo).data?.events ?? []).filter(keep);
  const dots = new Map<string, string[]>();
  for (const event of grid.toSorted(byStart))
    for (const day of daysOf(event, gridFrom, gridTo)) {
      const at = dayKey(day);
      dots.set(at, [...(dots.get(at) ?? []), colorOf(calendarKey(event))]);
    }

  const agendaDays = prefs.menuBarAgendaDays;
  const agendaFrom = selected.getTime();
  const agendaTo = addDays(selected, agendaDays).getTime();
  const agendaQuery = useCalendarEvents(agendaDays ? refs : [], agendaFrom, agendaTo);
  const agenda = (agendaQuery.data?.events ?? []).filter(keep).toSorted(byStart);
  const agendaByDay = Array.from({ length: agendaDays }, (_, i) => {
    const day = addDays(selected, i);
    const from = day.getTime();
    const to = addDays(day, 1).getTime();
    return { day, events: agenda.filter((e) => e.startMs < to && e.endMs > from) };
  }).filter((d) => d.events.length);

  // The item's next meeting and dot are about now, whatever day is picked, and your own calendars
  // only: someone else's shared one, or a subscription, isn't yours to attend.
  const today = startOfDay(now).getTime();
  const own = new Set(visible.filter((c) => c.info.owned).map((c) => c.key));
  const soon = (useCalendarEvents(refs, today, today + 2 * DAY).data?.events ?? []).filter(
    (e) => keep(e) && own.has(calendarKey(e)),
  );

  const writable = visible.filter((c) => c.info.writable);
  const target = defaultCalendarOf(writable, prefs.defaultCalendar);
  const opened = useCachedEvent(screen.kind === "event" ? screen.ref : null);

  const focusDay = (day: Date) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-day="${dayKey(day)}"]`)?.focus(),
    );
  const select = (day: Date) => {
    setSelected(startOfDay(day));
    if (!sameDay(startOfMonth(day), month)) setMonth(startOfMonth(day));
  };
  const goToday = () => {
    select(new Date());
    focusDay(new Date());
  };
  // As in Itsycal, the picked day comes along: the same date, or the month's last.
  const stepMonth = (by: number) => {
    const last = new Date(month.getFullYear(), month.getMonth() + by + 1, 0).getDate();
    const day = new Date(
      month.getFullYear(),
      month.getMonth() + by,
      Math.min(selected.getDate(), last),
    );
    select(day);
    if (document.activeElement?.closest("[data-day]")) focusDay(day);
  };
  const back = () => {
    setScreen({ kind: "days" });
    focusDay(selected);
  };
  const startNew = () => {
    if (!target) return;
    const day = startOfDay(selected).getTime();
    const start = sameDay(selected, now)
      ? Math.ceil(now.getTime() / (HOUR / 2)) * (HOUR / 2)
      : day + 9 * HOUR;
    setScreen({
      kind: "new",
      draft: {
        accountId: target.account.id,
        calendarId: target.info.id,
        startMs: start,
        endMs: start + HOUR,
        allDay: false,
      },
    });
  };
  const open = (event: CalEvent) =>
    setScreen({
      kind: "event",
      ref: { accountId: event.accountId, calendarId: event.calendarId, id: event.id },
    });
  const openSettings = () => {
    tellMain(MENU_BAR_HIDE);
    void appApi.openSettings({ pane: "calendar" });
  };

  useEffect(
    () =>
      window.desktopBridge.on(MENU_BAR_SHOWN, () => {
        const day = startOfDay(new Date());
        setSelected(day);
        setMonth(startOfMonth(day));
        setScreen(screenOnShow);
        setTiming(false);
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>(`[data-day="${dayKey(day)}"]`)?.focus(),
        );
      }),
    [],
  );

  const keys = useLatest({
    screen,
    selected,
    agendaByDay,
    select,
    focusDay,
    stepMonth,
    goToday,
    startNew,
    back,
    open,
    timing,
  });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const k = keys.current;
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (k.screen.kind !== "days") k.back();
        else if (k.timing) setTiming(false);
        else tellMain(MENU_BAR_HIDE);
        return;
      }
      if (k.screen.kind !== "days" || isTypingTarget(e) || e.altKey || e.ctrlKey) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog],[role=menu]")) return;
      const move = (by: number) => {
        const day = addDays(k.selected, by);
        k.select(day);
        k.focusDay(day);
      };
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      const key = e.key.toLowerCase();
      if (e.metaKey) {
        if (key === "arrowleft" || key === "arrowup") run(() => k.stepMonth(-1));
        else if (key === "arrowright" || key === "arrowdown") run(() => k.stepMonth(1));
        return;
      }
      if (key === "arrowleft") run(() => move(-1));
      else if (key === "arrowright") run(() => move(1));
      else if (key === "arrowup") run(() => move(-7));
      else if (key === "arrowdown") run(() => move(7));
      else if (key === "[") run(() => k.stepMonth(-1));
      else if (key === "]") run(() => k.stepMonth(1));
      else if (key === "t") run(k.goToday);
      else if (key === "n") run(k.startNew);
      else if (key === "enter") {
        const onDay =
          e.target === document.body || !!(e.target as HTMLElement).closest?.("[data-day]");
        const first = k.agendaByDay.find((d) => sameDay(d.day, k.selected))?.events[0];
        if (onDay && first) run(() => k.open(first));
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [keys]);

  // A sync can take the opened event away: back to the month, where the keys work again.
  useEffect(() => {
    if (eventGone(screen, opened)) keys.current.back();
  }, [screen, opened, keys]);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let sent = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height === sent) return;
      sent = height;
      tellMain(MENU_BAR_SET_HEIGHT, { height });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const awayFromToday = !sameDay(selected, now) || !sameDay(month, startOfMonth(now));
  const calendarOf = (event: CalEvent) => listed.find((c) => c.key === calendarKey(event));

  return (
    // The window shrinks a moment after its content: the surface fills it meanwhile. The
    // sidebar's palette, as the month it draws has there, painted over the Mac's glass as
    // see-through as the window's frame and rounded with it.
    <div
      data-app-sidebar=""
      className="min-h-screen overflow-hidden rounded-[16px] bg-frame text-sidebar-foreground"
    >
      <div ref={rootRef} className="flex flex-col">
        <Tray events={soon} timerEnd={countdown.end} />
        {screen.kind === "event" && opened ? (
          <EventDetail
            key={`${calendarKey(opened)}:${opened.id}`}
            event={opened}
            color={colorOf(calendarKey(opened))}
            calendar={calendarOf(opened)}
            onBack={back}
            onOpenInApp={() =>
              tellMain(MENU_BAR_OPEN_EVENT, {
                accountId: opened.accountId,
                calendarId: opened.calendarId,
                id: opened.id,
                startMs: opened.startMs,
              })
            }
            onDelete={(notify) => {
              actions.remove(opened, notify);
              back();
            }}
          />
        ) : screen.kind === "new" ? (
          <NewEventForm
            initial={screen.draft}
            calendars={writable}
            colorOf={colorOf}
            onCancel={back}
            onCreate={async (ref, input) => {
              const made = await actions.create(ref, input, false);
              if (!made) return;
              select(new Date(made.startMs));
              setScreen({ kind: "days" });
            }}
          />
        ) : (
          <>
            <div className="px-(--sidebar-content-inset) pb-2 pt-2">
              <div className="flex h-7 items-center pl-(--sidebar-row-content-inset) pr-0.5">
                <span className="flex-1 text-body font-medium text-sidebar-foreground">
                  {monthTitle(month)}
                </span>
                <HintTooltip label="Go to today" hint="T">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-pressed={!awayFromToday}
                    onClick={goToday}
                    className="rounded-md hover:bg-sidebar-row-hover"
                  >
                    Today
                  </Button>
                </HintTooltip>
                <MonthStep label="Previous month" onClick={() => stepMonth(-1)}>
                  <ChevronUpIcon className="size-3.5" />
                </MonthStep>
                <MonthStep label="Next month" onClick={() => stepMonth(1)}>
                  <ChevronDownIcon className="size-3.5" />
                </MonthStep>
              </div>
              <MonthDays
                month={month}
                firstWeekday={firstWeekday}
                weekNumbers={prefs.showWeekNumbers}
                selected={selected}
                onPick={select}
                dots={(day) => dots.get(dayKey(day)) ?? []}
                shadeWeekends
              />
            </div>
            {agendaDays ? (
              <div className="border-t border-border/60">
                <ScrollArea viewportClassName="max-h-[280px]" contentClassName="px-2 pb-2">
                  {agendaByDay.map(({ day, events }) => (
                    <section key={dayKey(day)} className="pt-3">
                      <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                        {dayTitle(day, now)}
                      </h3>
                      {events.map((event) => (
                        <div key={`${calendarKey(event)}:${event.id}`} className="relative">
                          <AgendaEvent
                            event={event}
                            color={colorOf(calendarKey(event))}
                            onOpen={open}
                            place
                            className={event.meetingLink ? "pr-14" : undefined}
                          />
                          {event.meetingLink ? (
                            <a
                              href={event.meetingLink}
                              target="_blank"
                              rel="noreferrer"
                              className={cn(
                                buttonVariants({ variant: "primary", size: "xs" }),
                                "absolute right-2 top-1.5",
                              )}
                            >
                              Join
                            </a>
                          ) : null}
                        </div>
                      ))}
                    </section>
                  ))}
                  {!agendaByDay.length && !agendaQuery.isPending ? (
                    <p className="px-2 pt-3 text-body text-muted-foreground">
                      {!visible.length
                        ? "No calendars shown."
                        : agendaDays === 1
                          ? "No events this day."
                          : `No events in these ${agendaDays} days.`}
                    </p>
                  ) : null}
                </ScrollArea>
              </div>
            ) : null}
            {timing ? (
              <TimerRow
                onStart={(minutes) => {
                  countdown.start(minutes);
                  setTiming(false);
                }}
                onClose={() => setTiming(false)}
              />
            ) : null}
            <div className="flex h-10 items-center gap-0.5 border-t border-border/60 px-2">
              <HintTooltip label="New event" hint="N">
                <IconButton label="New event" disabled={!target} onClick={startNew}>
                  <PlusIcon />
                </IconButton>
              </HintTooltip>
              {countdown.end !== null ? (
                <Button size="sm" variant="ghost-muted" onClick={countdown.stop}>
                  <TimerIcon />
                  Stop timer
                </Button>
              ) : (
                <HintTooltip label="Timer">
                  <IconButton label="Timer" active={timing} onClick={() => setTiming(!timing)}>
                    <TimerIcon />
                  </IconButton>
                </HintTooltip>
              )}
              <span className="flex-1" />
              <HintTooltip label={pinned ? "Unpin" : "Keep open"}>
                <IconButton
                  label={pinned ? "Unpin" : "Keep open"}
                  active={pinned}
                  aria-pressed={pinned}
                  onClick={() => {
                    setPinned(!pinned);
                    tellMain(MENU_BAR_SET_PINNED, { pinned: !pinned });
                  }}
                >
                  <PinIcon />
                </IconButton>
              </HintTooltip>
              <HintTooltip label="Calendar settings">
                <IconButton label="Calendar settings" onClick={openSettings}>
                  <SettingsIcon />
                </IconButton>
              </HintTooltip>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
