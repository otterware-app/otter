import { calendarPreferences, type WeekStart } from "./preferences";

export type CalendarMode = "day" | "week" | "month";

export const CALENDAR_MODES: { mode: CalendarMode; label: string }[] = [
  { mode: "day", label: "Day" },
  { mode: "week", label: "Week" },
  { mode: "month", label: "Month" },
];

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The locale's first day of the week (0 Sunday … 6 Saturday). */
const LOCALE_WEEK_START: number = (() => {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    return first ? first % 7 : 0;
  } catch {
    return 0;
  }
})();

const WEEK_START_DAY = { sunday: 0, monday: 1, saturday: 6 } as const;

export function weekStart(chosen: WeekStart = calendarPreferences().weekStart): number {
  return chosen === "auto" ? LOCALE_WEEK_START : WEEK_START_DAY[chosen];
}

export const isWeekend = (d: Date) => d.getDay() === 0 || d.getDay() === 6;

export function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Count calendar days across local offset changes. */
export function daysBetween(from: Date, to: Date) {
  const civil = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return (civil(to) - civil(from)) / DAY;
}

export function atMinute(day: Date, minute: number): number {
  const local = new Date(day);
  return local.setHours(0, minute, 0, 0);
}

export function startOfWeek(date: Date, start = weekStart()): Date {
  const d = startOfDay(date);
  return addDays(d, -((d.getDay() - start + 7) % 7));
}

/** ISO 8601 when weeks start on Monday (week 1 holds Jan 4); otherwise week 1 holds Jan 1. */
export function weekNumber(date: Date, start = weekStart()): number {
  const minimalDays = start === 1 ? 4 : 1;
  const utc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const dow = new Date(utc).getUTCDay();
  const ws = utc - ((dow - start + 7) % 7) * DAY;
  const year = new Date(ws + (7 - minimalDays) * DAY).getUTCFullYear();
  const anchor = Date.UTC(year, 0, minimalDays);
  const w1 = anchor - ((new Date(anchor).getUTCDay() - start + 7) % 7) * DAY;
  return 1 + Math.round((ws - w1) / (7 * DAY));
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD in local time: the route's and all-day events' dates. */
export const dayKey = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** `by` days on, counting only weekdays when weekends are hidden; from a weekend, the next weekday is 0. */
export function stepDays(date: Date, by: number, weekends = true): Date {
  if (weekends) return addDays(date, by);
  let d = startOfDay(date);
  while (isWeekend(d)) d = addDays(d, 1);
  for (let left = Math.abs(by); left > 0;) {
    d = addDays(d, Math.sign(by));
    if (!isWeekend(d)) left--;
  }
  return d;
}

export function visibleDays(
  mode: CalendarMode,
  date: Date,
  free = false,
  weekends = true,
  start = weekStart(),
): Date[] {
  if (mode === "day") return [startOfDay(date)];
  if (mode === "week") {
    const first = stepDays(free ? startOfDay(date) : startOfWeek(date, start), 0, weekends);
    return Array.from({ length: weekends ? 7 : 5 }, (_, i) => stepDays(first, i, weekends));
  }
  const first = startOfWeek(startOfMonth(date), start);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const weeks = Math.ceil((daysBetween(first, last) + 1) / 7);
  const days = Array.from({ length: Math.max(weeks, 5) * 7 }, (_, i) => addDays(first, i));
  return weekends ? days : days.filter((d) => !isWeekend(d));
}

export type CalendarRange = ReturnType<typeof calendarRange>;

export function calendarRange(
  mode: CalendarMode,
  date: Date,
  free: boolean,
  showWeekends: boolean,
  firstWeekday: number,
) {
  const weekends = showWeekends || mode === "day";
  const days = visibleDays(mode, date, free, weekends, firstWeekday);
  const buffer = mode === "month" ? 0 : 7;
  const strip = buffer
    ? Array.from({ length: days.length + buffer * 2 }, (_, i) =>
        stepDays(days[0], i - buffer, weekends),
      )
    : days;
  const from = strip[0].getTime();
  const to = addDays(strip[strip.length - 1], 1).getTime();
  return { mode, date, days, strip, buffer, from, to, weekends, firstWeekday };
}

export function step(mode: CalendarMode, date: Date, by: number): Date {
  if (mode === "day") return addDays(date, by);
  if (mode === "week") return addDays(date, by * 7);
  return new Date(date.getFullYear(), date.getMonth() + by, 1);
}

const WEEKDAY_SHORT_FMT = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const MONTH_TITLE_FMT = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const TIME_24_FMT = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const TIME_12_FMT = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const HOUR_12_FMT = new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12: true });
const LOCALE_HOUR12 =
  new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false;

export const weekdayShort = (d: Date) => WEEKDAY_SHORT_FMT.format(d);

export const monthTitle = (d: Date) => MONTH_TITLE_FMT.format(d);

function hour12(): boolean {
  const chosen = calendarPreferences().timeFormat;
  if (chosen !== "auto") return chosen === "12";
  return LOCALE_HOUR12;
}

export function timeLabel(d: Date): string {
  if (!hour12()) return TIME_24_FMT.format(d);
  return TIME_12_FMT.format(d).replace(/:00(?=\s|$)/, "");
}

const HOUR_LABELS_12 = Array.from({ length: 24 }, (_, h) =>
  HOUR_12_FMT.format(new Date(2000, 0, 1, h)),
);
const HOUR_LABELS_24 = Array.from({ length: 24 }, (_, h) =>
  TIME_24_FMT.format(new Date(2000, 0, 1, h)),
);

export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return hour12() ? HOUR_LABELS_12[h]! : HOUR_LABELS_24[h]!;
}

export function durationLabel(ms: number): string {
  const minutes = Math.round(ms / MINUTE);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m}min`;
  return m ? `${h}h ${m}min` : `${h}h`;
}

export const minutesOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
