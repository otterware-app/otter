import { type CalEvent, isOrganizer, hasGuests } from "./events";
import type { CalendarActions } from "./actions";
import { useEffect, useRef } from "react";
import { useLatest } from "@otter/client/use-latest";
import { isModClick } from "@otter/otter-web/extension-kit/keybindings/keys";
import { isTypingTarget } from "@otter/otter-web/extension-kit/keybindings/targets";
import { useCalendar } from "./calendar-store";
import {
  sameDay,
  startOfDay,
  startOfWeek,
  step,
  stepDays,
  type CalendarMode,
  type CalendarRange,
} from "./dates";

export function useCalendarNavigation(range: CalendarRange, onMode: (mode: CalendarMode) => void) {
  const { mode, date, days, strip, buffer, firstWeekday, weekends } = range;
  const setDate = useCalendar((s) => s.setDate);
  const select = useCalendar((s) => s.select);
  const setStart = useCalendar((s) => s.setStart);
  const setPeek = useCalendar((s) => s.setPeek);
  const stepGrid = useRef<((days: number) => void) | null>(null);

  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const layout = useLatest({ mode, weekends, firstWeekday });

  const go = (by: number) => {
    select(null);
    setDate(step(mode, date, by));
  };
  const openDay = (day: Date) => {
    select(null);
    setDate(day);
    onMode("day");
  };
  const openWeek = (day: Date) => {
    select(null);
    setDate(day);
    onMode("week");
  };

  // Today and the mini month glide there: the grid scrolls to the day, or,
  // from far off, starts a step short of it and scrolls the last step.
  const target = useCalendar((s) => s.target);
  const glide = useLatest((to: Date) => {
    cancelAnimationFrame(frame.current);
    const reveal = useCalendar.getState().reveal;
    select(reveal);
    const step = stepGrid.current;
    if (mode === "month" || !step) {
      setDate(to);
      return;
    }
    const aligned = stepDays(
      mode === "week" ? startOfWeek(to, firstWeekday) : startOfDay(to),
      0,
      weekends,
    );
    useCalendar.setState({ target: null, reveal: null });
    // Within the strip, glide there; from far off, start a step short of it.
    const at = strip.findIndex((d) => sameDay(d, aligned));
    if (at >= 0) {
      if (at !== buffer) step(at - buffer);
      return;
    }
    const lead = (aligned > days[0] ? 1 : -1) * days.length;
    setStart(stepDays(aligned, -lead, weekends));
    const origin = useCalendar.getState().date;
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(() => {
        const state = useCalendar.getState();
        const grid = layout.current;
        if (
          state.date === origin &&
          !state.target &&
          grid.mode === mode &&
          grid.weekends === weekends &&
          grid.firstWeekday === firstWeekday
        )
          stepGrid.current?.(lead);
      });
    });
  });
  useEffect(() => {
    // Glided already: a remount (Strict Mode's, or the panel opening Calendar) would drop the event it revealed.
    if (target && useCalendar.getState().target === target) glide.current(target);
  }, [target, glide]);

  const settle = (shift: number) => {
    const next = strip[buffer + shift];
    if (next) setStart(next);
  };
  const peek = (shift: number) => setPeek(shift ? (strip[buffer + shift] ?? null) : null);
  return { go, openDay, openWeek, stepGrid, settle, peek };
}

export function useCalendarKeys(
  go: (by: number) => void,
  selected: CalEvent | null,
  actions: CalendarActions,
) {
  const select = useCalendar((s) => s.select);
  const keys = useLatest({ go, selected, actions, select });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (isModClick(e) && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        useCalendar.getState().setPicking({ teamId: null });
        return;
      }
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !isTypingTarget(e) &&
        !useCalendar.getState().selection &&
        useCalendar.getState().team.length
      ) {
        e.preventDefault();
        useCalendar.getState().clearTeam();
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog],[role=menu]")) return;
      const k = keys.current;
      const key = e.key.toLowerCase();
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      // No single letters: they'd catch the app's own (G then I).
      if (key === "arrowright") run(() => k.go(1));
      else if (key === "arrowleft") run(() => k.go(-1));
      else if ((key === "backspace" || key === "delete") && k.selected && !k.selected.readOnly) {
        const event = k.selected;
        const mine = isOrganizer(event);
        run(() => {
          k.actions.remove(event, hasGuests(event) && mine);
          k.select(null);
        });
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [keys]);
}
