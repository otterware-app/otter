import { Fragment, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronUpIcon, Undo2Icon } from "lucide-react";
import { useCalendar } from "../calendar-store";
import { useCalendarPreferences } from "../preferences";
import {
  addDays,
  sameDay,
  startOfMonth,
  startOfWeek,
  visibleDays,
  weekNumber,
  weekStart,
  type CalendarMode,
} from "../dates";
import { IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";

export function MiniMonth({ mode }: { mode: CalendarMode }) {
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
  const first = startOfWeek(shown, firstWeekday);
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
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
      <div
        className={cn(
          "grid text-center",
          showWeekNumbers ? "grid-cols-[22px_repeat(7,minmax(0,1fr))]" : "grid-cols-7",
        )}
      >
        {showWeekNumbers ? <span aria-hidden /> : null}
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()} className="py-1 text-3xs text-sidebar-muted-foreground">
            {d.toLocaleDateString(undefined, { weekday: "narrow" })}
          </span>
        ))}
        {days.map((d, i) => {
          const t = d.getTime();
          const inView = (day: Date | undefined) =>
            mode !== "month" && !!day && day.getTime() >= viewFrom && day.getTime() <= viewTo;
          const isToday = sameDay(d, today);
          const viewed = inView(d);
          const outside = d.getMonth() !== shown.getMonth();
          // The days in view are one band per row, rounded where it starts and ends.
          const col = i % 7;
          const opens = viewed && (col === 0 || !inView(days[i - 1]));
          const closes = viewed && (col === 6 || !inView(days[i + 1]));
          const week = showWeekNumbers && col === 0 ? weekNumber(d, firstWeekday) : null;
          return (
            <Fragment key={t}>
              {week !== null ? (
                <button
                  type="button"
                  onClick={() => goTo(d)}
                  title={`Week ${week}`}
                  aria-label={`Week ${week}`}
                  className="my-px mr-0.5 flex h-[26px] cursor-pointer items-center justify-center rounded-pill text-3xs tabular-nums text-sidebar-muted-foreground/55 outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {week}
                </button>
              ) : null}
              <div
                className={cn(
                  "my-px flex h-[26px] items-center justify-center",
                  viewed && "bg-sidebar-row-selected",
                  opens && "rounded-l-pill",
                  closes && "rounded-r-pill",
                )}
              >
                <button
                  type="button"
                  onClick={() => goTo(d)}
                  aria-current={isToday ? "date" : undefined}
                  className={cn(
                    "flex h-[26px] w-full max-w-[26px] cursor-pointer items-center justify-center rounded-pill text-2xs tabular-nums outline-none",
                    isToday
                      ? "bg-calendar-today font-medium text-white"
                      : viewed
                        ? "text-sidebar-foreground hover:bg-sidebar-row-hover"
                        : outside
                          ? "text-sidebar-muted-foreground/50 hover:bg-sidebar-row-hover"
                          : "text-sidebar-foreground hover:bg-sidebar-row-hover",
                  )}
                >
                  {d.getDate()}
                </button>
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function MonthStep({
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
      className="rounded-pill hover:bg-sidebar-row-hover"
    >
      {children}
    </IconButton>
  );
}
