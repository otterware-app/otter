import type { ScheduledTaskInput, TaskSchedule } from "@otter/contracts/scheduled";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const clock = (hour: number, minute: number) =>
  new Date(2000, 0, 1, hour, minute).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

const ordinal = (n: number) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

const plural = (n: number, unit: string) => (n === 1 ? unit : `${n} ${unit}s`);

export function everyText(ms: number): string {
  if (ms % DAY === 0) return `Every ${plural(ms / DAY, "day")}`;
  if (ms % HOUR === 0) return `Every ${plural(ms / HOUR, "hour")}`;
  if (ms % MINUTE === 0) return `Every ${plural(ms / MINUTE, "minute")}`;
  return `Every ${plural(Math.round(ms / 1000), "second")}`;
}

const NUMBER = /^\d+$/;

/** Days of the week a cron field names (`1-5`, `1,3,5`, `0`), or null for anything else. */
function weekdays(field: string): number[] | null {
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range && Number(range[1]) <= Number(range[2]) && Number(range[2]) <= 7)
      for (let d = Number(range[1]); d <= Number(range[2]); d++) days.add(d % 7);
    else if (/^[0-7]$/.test(part)) days.add(Number(part) % 7);
    else return null;
  }
  return days.size > 0 ? [...days].sort() : null;
}

const CRON_STEP = /^\*\/(\d+)$/;
const NAMED_WEEKDAYS: Record<string, string> = { "1,2,3,4,5": "Weekdays", "0,6": "Weekends" };

function anyMonthCron(expr: string) {
  const fields = expr.trim().split(/\s+/);
  const [minute, hour, monthDay, month, weekday] = fields;
  return fields.length === 5 && month === "*" ? { minute, hour, monthDay, weekday } : null;
}

/** How many minutes apart a list of them is ("4,19,34,49": 15), around the hour; null when uneven. */
function evenlyApart(minutes: string): number | null {
  if (!/^\d+(,\d+)+$/.test(minutes)) return null;
  const at = minutes.split(",").map(Number);
  const apart = 60 / at.length;
  return at.every((m, i) => m < 60 && m === at[0] + i * apart) ? apart : null;
}

function withinHourText(minute: string): string | null {
  if (minute === "*") return "Every minute";
  const step = CRON_STEP.exec(minute);
  if (step) return `Every ${plural(Number(step[1]), "minute")}`;
  if (minute === "0") return "Every hour";
  const apart = evenlyApart(minute);
  if (apart) return `Every ${plural(apart, "minute")}`;
  return NUMBER.test(minute) ? `Hourly at :${minute.padStart(2, "0")}` : null;
}

function weekdaysText(field: string): string | null {
  const days = weekdays(field);
  if (!days) return null;
  if (days.length === 7) return "Every day";
  if (days.length === 1) return `Every ${DAYS[days[0]]}`;
  return NAMED_WEEKDAYS[days.join(",")] ?? days.map((d) => DAYS[d].slice(0, 3)).join(", ");
}

function daysText(monthDay: string, weekday: string): string | null {
  if (monthDay === "*") return weekday === "*" ? "Every day" : weekdaysText(weekday);
  if (weekday !== "*" || !NUMBER.test(monthDay)) return null;
  return `Monthly on the ${ordinal(Number(monthDay))}`;
}

/** A cron that runs all day, every day, by how often: "Every 15 minutes", "Every 2 hours". */
function cronInterval(expr: string): string | null {
  const cron = anyMonthCron(expr);
  if (!cron || cron.monthDay !== "*" || cron.weekday !== "*") return null;
  if (cron.hour === "*") return withinHourText(cron.minute);
  const hours = NUMBER.test(cron.minute) && CRON_STEP.exec(cron.hour);
  return hours ? `Every ${plural(Number(hours[1]), "hour")}` : null;
}

export function cronText(expr: string): string | null {
  const interval = cronInterval(expr);
  if (interval) return interval;
  const cron = anyMonthCron(expr);
  if (!cron || !NUMBER.test(cron.minute) || !/^\d+(,\d+)*$/.test(cron.hour)) return null;
  const days = daysText(cron.monthDay, cron.weekday);
  const times = cron.hour.split(",").map((hour) => clock(Number(hour), Number(cron.minute)));
  return days ? `${days} at ${times.join(", ")}` : null;
}

/** How often a task runs, when that's all day long; null for one with times of its own. */
export function intervalText(schedule: TaskSchedule): string | null {
  if (schedule.kind === "every") return schedule.everyMs < DAY ? everyText(schedule.everyMs) : null;
  return schedule.kind === "cron" ? cronInterval(schedule.expr) : null;
}

const onceText = (at: string) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? "Once"
    : `Once, ${date.toLocaleString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "numeric",
        minute: "2-digit",
      })}`;
};

/** When a task runs, in words: "Weekdays at 8:00 AM", "Every 2 hours", "Once, Mon 9 Nov, 9:00 AM". */
export function scheduleText(schedule: TaskSchedule, here = localTimeZone()): string {
  if (schedule.kind === "every") return everyText(schedule.everyMs);
  if (schedule.kind === "at") return onceText(schedule.at);
  if (schedule.kind === "other") return schedule.text;
  const text = cronText(schedule.expr) ?? `Cron ${schedule.expr}`;
  return schedule.tz && schedule.tz !== here ? `${text} (${schedule.tz})` : text;
}

/** A day and time near `now`: "today at 6:47 PM", "tomorrow at 9:00 AM", "yesterday at…", "Monday at…". */
export function dayTimeText(at: number, now: number): string {
  const date = new Date(at);
  const time = timeText(at);
  const days = daysAway(at, now);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  if (days === -1) return `yesterday at ${time}`;
  if (days > 1 && days < 7) return `${DAYS[date.getDay()]} at ${time}`;
  const day = date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return `${day} at ${time}`;
}

/** Whole days from today to the day of `at`. */
export const daysAway = (at: number, now: number) =>
  Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);

export const timeText = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** When something is next, as short as it stays clear: "8:00 PM" today, "Tue 7:15 AM", "Jan 3". */
export function shortTimeText(at: number, now: number): string {
  if (at <= now) return "now";
  const date = new Date(at);
  const days = daysAway(at, now);
  if (days >= 7) return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const time = timeText(at);
  return days === 0 ? time : `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

/** How long until `at`: "in 5 min", "in 3 h", "in 2 days"; "now" once it's due. */
export function untilText(at: number, now: number): string {
  const left = at - now;
  if (left < MINUTE) return "now";
  if (left < HOUR) return `in ${Math.round(left / MINUTE)} min`;
  if (left < DAY) return `in ${Math.round(left / HOUR)} h`;
  const days = Math.round(left / DAY);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}

export function durationText(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < MINUTE) return `${Math.round(ms / 1000)} s`;
  return `${Math.floor(ms / MINUTE)} min ${Math.round((ms % MINUTE) / 1000)} s`;
}

export type Repeat = "daily" | "weekdays" | "weekly" | "monthly" | "interval" | "once" | "cron";

/** The editor's "when", in the fields a person picks. */
export type WhenForm = {
  repeat: Repeat;
  /** HH:MM */
  time: string;
  weekday: number;
  monthDay: number;
  every: number;
  unit: "minutes" | "hours";
  /** A local datetime, YYYY-MM-DDTHH:MM. */
  once: string;
  cron: string;
  tz: string;
};

const pad = (n: number) => String(n).padStart(2, "0");

export const localDateTime = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

export function newWhenForm(now = new Date()): WhenForm {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return {
    repeat: "daily",
    time: "09:00",
    weekday: 1,
    monthDay: 1,
    every: 1,
    unit: "hours",
    once: localDateTime(tomorrow),
    cron: "0 9 * * *",
    tz: localTimeZone(),
  };
}

function onceForm(form: WhenForm, at: string): WhenForm | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return { ...form, repeat: "once", once: localDateTime(date) };
}

function intervalForm(form: WhenForm, everyMs: number): WhenForm {
  const wholeHours = everyMs % HOUR === 0;
  return {
    ...form,
    repeat: "interval",
    unit: wholeHours ? "hours" : "minutes",
    every: Math.max(1, Math.round(everyMs / (wholeHours ? HOUR : MINUTE))),
  };
}

function presetDays(monthDay: string, weekday: string): Partial<WhenForm> | null {
  if (monthDay === "*") {
    if (weekday === "*") return { repeat: "daily" };
    if (weekday === "1-5") return { repeat: "weekdays" };
    return /^[0-7]$/.test(weekday) ? { repeat: "weekly", weekday: Number(weekday) % 7 } : null;
  }
  const day = Number(monthDay);
  const inMonth = NUMBER.test(monthDay) && day >= 1 && day <= 31;
  return weekday === "*" && inMonth ? { repeat: "monthly", monthDay: day } : null;
}

function presetOfCron(expr: string): Partial<WhenForm> | null {
  const cron = anyMonthCron(expr);
  if (!cron || !NUMBER.test(cron.minute) || !NUMBER.test(cron.hour)) return null;
  const days = presetDays(cron.monthDay, cron.weekday);
  return days && { ...days, time: `${pad(Number(cron.hour))}:${pad(Number(cron.minute))}` };
}

export function whenFormOf(schedule: TaskSchedule, now = new Date()): WhenForm | null {
  const form = newWhenForm(now);
  switch (schedule.kind) {
    case "other":
      return null;
    case "at":
      return onceForm(form, schedule.at);
    case "every":
      return intervalForm(form, schedule.everyMs);
    case "cron": {
      const agentZone = "";
      const zoned = { ...form, tz: schedule.tz ?? agentZone };
      const preset = presetOfCron(schedule.expr);
      return { ...zoned, ...(preset ?? { repeat: "cron", cron: schedule.expr }) };
    }
  }
}

export function scheduleOfForm(form: WhenForm): ScheduledTaskInput["schedule"] {
  const [hour, minute] = form.time.split(":").map(Number);
  const at = `${minute || 0} ${hour || 0}`;
  const cron = (expr: string) => ({
    kind: "cron" as const,
    expr,
    ...(form.tz ? { tz: form.tz } : {}),
  });
  switch (form.repeat) {
    case "daily":
      return cron(`${at} * * *`);
    case "weekdays":
      return cron(`${at} * * 1-5`);
    case "weekly":
      return cron(`${at} * * ${form.weekday}`);
    case "monthly":
      return cron(`${at} ${form.monthDay} * *`);
    case "interval":
      return {
        kind: "every",
        everyMs: Math.max(1, form.every) * (form.unit === "hours" ? HOUR : MINUTE),
      };
    case "once":
      return { kind: "at", at: new Date(form.once).toISOString() };
    case "cron":
      return cron(form.cron.trim());
  }
}

/** What's wrong with the "when", if anything. */
export function whenProblem(form: WhenForm, now = Date.now()): string | null {
  const timed = ["daily", "weekdays", "weekly", "monthly"].includes(form.repeat);
  if (timed && !/^\d{2}:\d{2}$/.test(form.time)) return "Pick a time.";
  if (form.repeat === "once") {
    const at = new Date(form.once).getTime();
    if (Number.isNaN(at)) return "Pick a date and time.";
    if (at <= now) return "Pick a time in the future.";
  }
  if (form.repeat === "interval" && (!Number.isInteger(form.every) || form.every < 1))
    return "Run it at least every minute.";
  if (form.repeat === "cron" && ![5, 6].includes(form.cron.trim().split(/\s+/).length))
    return "A cron expression has five fields: minute hour day month weekday.";
  return null;
}
