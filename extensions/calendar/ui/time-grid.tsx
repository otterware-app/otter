import type { MutableRefObject } from "react";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { useCalendar, type DraftEvent } from "./calendar-store";
import { DAY, addDays, hourLabel, minutesOfDay, sameDay, timeLabel, weekdayShort } from "./dates";
import { rangeLabel } from "./event-style";
import { cn } from "@otter/ui/lib/utils";
import { useNow } from "./use-now";
import { type CalEvent, type CalendarRef, calendarKey, eventKey } from "./events";
import type { CalendarActions } from "./actions";
import { HOUR_PX, layoutDay } from "./grid/layout";
import { AllDayRow, TimedEvent, DraftBlock, NowLine } from "./grid/event-blocks";
import { GUTTER_PX, useGridScroll } from "./grid/use-grid-scroll";
import { useGridGestures } from "./grid/use-grid-gestures";

export function TimeGrid({
  days,
  visible,
  buffer,
  stepRef,
  onSettle,
  onPeek,
  events,
  draft: savedDraft,
  colorOf,
  defaultCalendar,
  actions,
  onOpenDay,
}: {
  days: Date[];
  visible: number;
  buffer: number;
  stepRef: MutableRefObject<((days: number) => void) | null>;
  onSettle: (shift: number) => void;
  onPeek: (shift: number) => void;
  events: CalEvent[];
  draft: DraftEvent | null;
  colorOf: (accountId: string) => string;
  defaultCalendar: CalendarRef | null;
  actions: CalendarActions;
  onOpenDay: (day: Date) => void;
}) {
  const selection = useCalendar((s) => s.selection);
  const select = useCalendar((s) => s.select);

  const { scrollRef, colW } = useGridScroll(days, visible, buffer, stepRef, onSettle, onPeek);
  const { columnsRef, preview, creating, onEventDown, onColumnsDown, onMove, onUp, onCancel } =
    useGridGestures(days, events, defaultCalendar, actions);
  const draft = creating ?? savedDraft;
  const now = useNow();
  const nowY = (minutesOfDay(now) / 60) * HOUR_PX;

  const timed = events.filter((e) => !e.allDay && e.endMs - e.startMs < DAY);
  const allDay = events.filter((e) => e.allDay || e.endMs - e.startMs >= DAY);
  const timedByDay = days.map((day) => {
    const dayStart = day.getTime();
    const dayEnd = addDays(day, 1).getTime();
    const list: CalEvent[] = [];
    for (const e of timed) {
      const item =
        preview && preview.key === eventKey(e)
          ? { ...e, startMs: preview.startMs, endMs: preview.endMs }
          : e;
      if (item.endMs > dayStart && item.startMs < dayEnd) list.push(item);
    }
    return list;
  });
  const selectedKey = selection && !("draft" in selection) ? eventKey(selection) : null;
  const todayIndex = days.findIndex((d) => sameDay(d, now));

  const stripWidth = colW * days.length;
  return (
    <ScrollArea
      ref={scrollRef}
      className="min-h-0 flex-1"
      viewportClassName="overscroll-contain pb-3"
    >
      <div
        className="relative"
        style={{ width: GUTTER_PX + stripWidth, visibility: colW ? undefined : "hidden" }}
      >
        {/* Day names and the all-day row stay on top; the corner, on both. */}
        <div className="scroll-header sticky top-0 z-30 flex border-b border-border/60">
          <div
            className="sticky left-0 z-10 flex shrink-0 items-end justify-end bg-canvas pb-1.5 pr-2"
            style={{ width: GUTTER_PX }}
          >
            <span className="truncate text-3xs text-faint-foreground">{CACHED_ZONE_LABEL}</span>
          </div>
          <div className="flex flex-col" style={{ width: stripWidth }}>
            <div className="flex">
              {days.map((day) => {
                const today = sameDay(day, now);
                return (
                  <button
                    key={day.getTime()}
                    type="button"
                    onClick={() => onOpenDay(day)}
                    aria-current={today ? "date" : undefined}
                    style={{ width: colW }}
                    className="group/day @container flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 text-body outline-none"
                  >
                    <span
                      className={cn(
                        "@max-[4rem]:sr-only",
                        today ? "font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {weekdayShort(day)}
                    </span>
                    <span
                      className={cn(
                        "flex h-5 min-w-5 items-center justify-center rounded-pill px-1 tabular-nums group-focus-visible/day:ring-2 group-focus-visible/day:ring-focus-ring",
                        today
                          ? "bg-calendar-today font-medium text-white"
                          : "text-muted-foreground group-hover/day:bg-accent-surface group-hover/day:text-foreground",
                      )}
                    >
                      {day.getDate()}
                    </span>
                  </button>
                );
              })}
            </div>
            <AllDayRow
              days={days}
              events={allDay}
              colorOf={colorOf}
              selectedKey={selectedKey}
              onSelect={(event) =>
                select({ accountId: event.accountId, calendarId: event.calendarId, id: event.id })
              }
            />
          </div>
        </div>

        <div className="relative flex" style={{ height: 24 * HOUR_PX }}>
          {/* Hours: the label sits on its line; the column stays as days slide under. */}
          <div
            className="sticky left-0 z-20 shrink-0 select-none bg-canvas"
            style={{ width: GUTTER_PX }}
          >
            {Array.from({ length: 23 }, (_, i) => i + 1).map((hour) =>
              todayIndex >= 0 && Math.abs(hour * HOUR_PX - nowY) < 20 ? null : (
                <span
                  key={hour}
                  className="absolute right-2 -translate-y-1/2 text-3xs whitespace-nowrap tabular-nums text-faint-foreground"
                  style={{ top: hour * HOUR_PX }}
                >
                  {hourLabel(hour)}
                </span>
              ),
            )}
            {todayIndex >= 0 ? (
              <span
                className="absolute right-0.5 z-10 -translate-y-1/2 rounded-pill bg-calendar-today px-1 py-px text-3xs font-medium whitespace-nowrap tabular-nums text-white"
                style={{ top: `clamp(0.625rem, ${nowY}px, 100% - 0.625rem)` }}
              >
                {timeLabel(now)}
              </span>
            ) : null}
          </div>

          <div
            ref={columnsRef}
            className="relative isolate flex shrink-0 select-none"
            style={{ width: stripWidth }}
            onPointerDown={onColumnsDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onCancel}
            onLostPointerCapture={onCancel}
          >
            {/* Hour lines. */}
            <div aria-hidden className="pointer-events-none absolute inset-0">
              {Array.from({ length: 24 }, (_, hour) => (
                <div
                  key={hour}
                  className="absolute inset-x-0 border-t border-border/40"
                  style={{ top: hour * HOUR_PX }}
                />
              ))}
            </div>
            {days.map((day, i) => {
              const dayStart = day.getTime();
              const dayEnd = addDays(day, 1).getTime();
              const shown = timedByDay[i]!;
              const layout = layoutDay(shown);
              const weekend = day.getDay() === 0 || day.getDay() === 6;
              return (
                <div
                  key={dayStart}
                  style={{ width: colW }}
                  className={cn(
                    "relative shrink-0 border-l border-border/40",
                    weekend && "bg-foreground/[0.015]",
                  )}
                >
                  {shown.map((event) => {
                    const { col, cols } = layout.get(event)!;
                    const key = eventKey(event);
                    return (
                      <TimedEvent
                        key={key}
                        event={event}
                        dayStart={dayStart}
                        col={col}
                        cols={cols}
                        color={colorOf(calendarKey(event))}
                        selected={key === selectedKey}
                        dragging={preview?.key === key}
                        onPointerDown={onEventDown}
                      />
                    );
                  })}
                  {draft && !draft.allDay && draft.endMs > dayStart && draft.startMs < dayEnd ? (
                    <DraftBlock
                      title={draft.startMs >= dayStart ? draft.title : undefined}
                      startMs={Math.max(draft.startMs, dayStart)}
                      endMs={Math.min(draft.endMs, dayEnd)}
                      label={
                        draft.startMs >= dayStart ? rangeLabel(draft.startMs, draft.endMs) : null
                      }
                      dayStart={dayStart}
                      color={colorOf(calendarKey(draft))}
                    />
                  ) : null}
                  {i === todayIndex ? <NowLine now={now} strong /> : null}
                </div>
              );
            })}
            {todayIndex >= 0 ? <NowLine now={now} /> : null}
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
const CACHED_ZONE_LABEL =
  new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName")?.value ?? "";
