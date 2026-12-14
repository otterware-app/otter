import { calendarKey, eventKey, type CalEvent } from "./events";
import { useNow } from "./use-now";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useCalendar, type DraftEvent } from "./calendar-store";
import { DAY, addDays, atMinute, sameDay, timeLabel, weekdayShort, weekNumber } from "./dates";
import { eventStyle, isPending } from "./event-style";
import { cn } from "@otter/ui/lib/utils";

const ROW_PX = 22;

export function MonthGrid({
  days,
  columns,
  month,
  firstWeekday,
  showWeekNumbers,
  events,
  draft,
  colorOf,
  defaultCalendar,
  onOpenDay,
  onOpenWeek,
}: {
  days: Date[];
  columns: number;
  month: number;
  firstWeekday: number;
  showWeekNumbers: boolean;
  events: CalEvent[];
  draft: DraftEvent | null;
  colorOf: (accountId: string) => string;
  defaultCalendar: { accountId: string; calendarId: string } | null;
  onOpenDay: (day: Date) => void;
  onOpenWeek: (day: Date) => void;
}) {
  const selection = useCalendar((s) => s.selection);
  const select = useCalendar((s) => s.select);
  const setDraft = useCalendar((s) => s.setDraft);
  const now = useNow();
  const weeks = days.length / columns;
  const selectedKey = selection && !("draft" in selection) ? eventKey(selection) : null;

  const gridRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(4);
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const cell = el.clientHeight / weeks;
      setFit(Math.max(1, Math.floor((cell - 30) / ROW_PX)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [weeks]);

  const sorted = [...events].sort(
    (a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs || b.endMs - a.endMs,
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="grid shrink-0 border-b border-border/60"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {days.slice(0, columns).map((day) => (
          <div
            key={day.getDay()}
            className="flex h-9 items-center justify-center text-body text-muted-foreground"
          >
            {weekdayShort(day)}
          </div>
        ))}
      </div>
      <div
        ref={gridRef}
        className="grid min-h-0 flex-1"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))`,
        }}
      >
        {days.map((day, i) => {
          const start = day.getTime();
          const end = addDays(day, 1).getTime();
          const today = sameDay(day, now);
          const outside = day.getMonth() !== month;
          const dayEvents = sorted.filter((e) => e.endMs > start && e.startMs < end);
          const overflow = dayEvents.length > fit;
          const shown = overflow ? dayEvents.slice(0, fit - 1) : dayEvents;
          const draftHere = draft && draft.startMs >= start && draft.startMs < end;
          return (
            <div
              key={start}
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest("[data-event]") || !defaultCalendar) return;
                setDraft({
                  ...defaultCalendar,
                  startMs: atMinute(day, 9 * 60),
                  endMs: atMinute(day, 10 * 60),
                  allDay: false,
                });
              }}
              className={cn(
                "@container flex min-h-0 min-w-0 flex-col gap-px overflow-hidden px-1 pb-1",
                i % columns !== 0 && "border-l border-border/40",
                i >= columns && "border-t border-border/40",
                (day.getDay() === 0 || day.getDay() === 6) && "bg-foreground/[0.015]",
              )}
            >
              <div
                className={cn(
                  "flex h-7 shrink-0 items-center gap-1",
                  showWeekNumbers && i % columns === 0 ? "justify-between" : "justify-end",
                )}
              >
                {showWeekNumbers && i % columns === 0 ? (
                  <button
                    type="button"
                    onClick={() => onOpenWeek(day)}
                    aria-label={`Week ${weekNumber(day, firstWeekday)}`}
                    className="flex h-5 shrink-0 cursor-pointer items-center rounded-sm px-1 text-2xs font-medium tabular-nums text-faint-foreground outline-none hover:bg-accent-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    W{weekNumber(day, firstWeekday)}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => onOpenDay(day)}
                  aria-current={today ? "date" : undefined}
                  className={cn(
                    "flex h-5 min-w-5 cursor-pointer items-center justify-center rounded-pill px-1 text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                    !today && "hover:bg-accent-surface",
                    today
                      ? "bg-calendar-today font-medium text-white"
                      : outside
                        ? "text-muted-foreground/50 hover:text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {day.getDate() === 1 && !today
                    ? day.toLocaleDateString(undefined, { month: "long", day: "numeric" })
                    : day.getDate()}
                </button>
              </div>
              {shown.map((event) => {
                const key = eventKey(event);
                const selected = key === selectedKey;
                const solid = event.allDay || event.endMs - event.startMs >= DAY;
                const time = solid ? null : timeLabel(new Date(event.startMs));
                return (
                  <button
                    key={key}
                    type="button"
                    data-event=""
                    data-event-key={key}
                    title={time ? `${event.title} · ${time}` : event.title}
                    onClick={() =>
                      select({
                        accountId: event.accountId,
                        calendarId: event.calendarId,
                        id: event.id,
                      })
                    }
                    style={
                      solid || selected
                        ? eventStyle(colorOf(calendarKey(event)), event, selected)
                        : ({ "--event-color": colorOf(calendarKey(event)) } as CSSProperties)
                    }
                    className={cn(
                      "flex h-5 shrink-0 cursor-default items-center gap-1 overflow-hidden rounded-md border border-transparent px-1 text-left text-2xs",
                      solid && isPending(event) && !selected && "border-dashed",
                      !solid && !selected && "hover:bg-accent-surface",
                      outside && !selected && "opacity-60",
                      event.response === "declined" && "line-through opacity-50",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "h-3 w-[3px] shrink-0 rounded-full",
                        isPending(event) && !solid
                          ? "border border-(--event-color)"
                          : "bg-(--event-color)",
                        selected && "bg-current",
                      )}
                    />
                    <span
                      className={cn(
                        "truncate font-medium @min-[6rem]:text-xs",
                        !selected && "text-foreground",
                      )}
                    >
                      {event.title}
                    </span>
                    {time ? (
                      <span
                        className={cn(
                          "ml-auto shrink-0 tabular-nums @max-[8rem]:sr-only",
                          selected ? "opacity-80" : "text-muted-foreground",
                        )}
                      >
                        {time}
                      </span>
                    ) : null}
                  </button>
                );
              })}
              {draftHere ? (
                <div
                  data-event=""
                  data-event-key="draft"
                  style={eventStyle(colorOf(calendarKey(draft)), { response: null }, true)}
                  className="flex h-5 shrink-0 items-center rounded-md border px-1.5 text-2xs font-medium @min-[6rem]:text-xs"
                >
                  <span className="truncate">{draft.title?.trim() || "New event"}</span>
                </div>
              ) : null}
              {overflow ? (
                <button
                  type="button"
                  onClick={() => onOpenDay(day)}
                  className="h-5 shrink-0 cursor-pointer rounded-sm px-1 text-left text-2xs text-muted-foreground hover:bg-accent-surface hover:text-foreground"
                >
                  {dayEvents.length - shown.length} more
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
