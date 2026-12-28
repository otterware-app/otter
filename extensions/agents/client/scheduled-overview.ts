import type { ScheduledTask, TaskRun } from "@otter/contracts/scheduled";
import { agentKey, keyOf, needsAttention, taskProblem } from "./agent-scheduled.ts";
import { scheduleText, timeText } from "./scheduled-text.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How often tasks run, most often first; tasks are listed under these. */
export const RHYTHMS = [
  { id: "hour", title: "Several times an hour" },
  { id: "day", title: "Several times a day" },
  { id: "daily", title: "Daily" },
  { id: "weekly", title: "Weekly" },
  { id: "monthly", title: "Monthly" },
  { id: "once", title: "Once" },
  { id: "other", title: "On other occasions" },
] as const;
export type Rhythm = (typeof RHYTHMS)[number]["id"];

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/** The values a cron field names between `min` and `max`; null when it isn't one Otter reads. */
function cronValues(field: string, min: number, max: number): number[] | null {
  const values = new Set<number>();
  const named = field.toUpperCase().replace(/[A-Z]{3}/g, (name) => {
    const day = max === 7 ? WEEKDAYS.indexOf(name) : -1;
    return day < 0 ? name : String(day);
  });
  for (const part of named.split(",")) {
    const match = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const [, first, last, step] = match;
    const from = first === undefined ? min : Number(first);
    const to = last !== undefined ? Number(last) : first === undefined || step ? max : from;
    if (from < min || to > max || Number(step ?? 1) < 1) return null;
    for (let value = from; value <= to; value += Number(step ?? 1))
      values.add(max === 7 ? value % 7 : value);
  }
  return [...values].sort((a, b) => a - b);
}

/** When a cron runs: how often in an hour and in a day, on which days. */
function cronShape(expr: string) {
  const fields = expr.trim().split(/\s+/);
  // Six fields start with seconds.
  const [minute, hour, monthDay, month, weekday] = fields.length === 6 ? fields.slice(1) : fields;
  if (weekday === undefined || fields.length > 6) return null;
  const minutes = cronValues(minute, 0, 59);
  const hours = cronValues(hour, 0, 23);
  const weekdays = cronValues(weekday.replace("?", "*"), 0, 7);
  const monthDays = cronValues(monthDay.replace("?", "*"), 1, 31);
  if (!minutes || !hours || !weekdays || !monthDays) return null;
  return {
    perHour: minutes.length,
    perDay: minutes.length * hours.length,
    weekdays,
    monthDays,
    everyMonth: month === "*",
  };
}

function cronRhythm(expr: string): Rhythm {
  const shape = cronShape(expr);
  if (!shape) return "other";
  if (!shape.everyMonth || shape.monthDays.length < 4) return "monthly";
  if (shape.weekdays.length < 5 || shape.monthDays.length < 20) return "weekly";
  if (shape.perHour > 1) return "hour";
  return shape.perDay > 1 ? "day" : "daily";
}

export function rhythmOf({ schedule }: Pick<ScheduledTask, "schedule">): Rhythm {
  if (schedule.kind === "cron") return cronRhythm(schedule.expr);
  if (schedule.kind === "at") return "once";
  if (schedule.kind === "other") return "other";
  if (schedule.everyMs < HOUR) return "hour";
  if (schedule.everyMs < DAY) return "day";
  if (schedule.everyMs < 2 * DAY) return "daily";
  return schedule.everyMs < 14 * DAY ? "weekly" : "monthly";
}

const day = (at: number, format: Intl.DateTimeFormatOptions) =>
  new Date(at).toLocaleDateString(undefined, format);

const weekdayIn = (at: number, timeZone?: string) => {
  try {
    return new Date(at).toLocaleDateString("en", { weekday: "short", timeZone });
  } catch {
    return null;
  }
};

/** How often a task runs, short enough for its row, on this device's clock: "Every 15 min", "Daily 8:00 AM". */
export function cadenceText(task: ScheduledTask): string {
  const { schedule, nextRunAt } = task;
  const text = scheduleText(schedule);
  switch (rhythmOf(task)) {
    case "hour":
    case "day": {
      const often = /^(Every|Hourly)\b[^(]*/.exec(text)?.[0].trim();
      if (often && !often.startsWith("Every day"))
        return often.replace(/ minutes?$/, " min").replace(/(\d) hours$/, "$1 h");
      const perDay = schedule.kind === "cron" ? cronShape(schedule.expr)?.perDay : undefined;
      return perDay ? `${perDay} times a day` : text;
    }
    case "daily": {
      if (!nextRunAt || (schedule.kind === "every" && schedule.everyMs !== DAY)) return text;
      const weekdays =
        schedule.kind === "cron" && cronShape(schedule.expr)?.weekdays.join() === "1,2,3,4,5";
      // Monday to Friday there can be Sunday to Thursday here.
      if (weekdays && schedule.tz && weekdayIn(nextRunAt, schedule.tz) !== weekdayIn(nextRunAt))
        return text;
      return `${weekdays ? "Weekdays" : "Daily"} ${timeText(nextRunAt)}`;
    }
    case "weekly": {
      const once =
        schedule.kind === "cron"
          ? cronShape(schedule.expr)?.weekdays.length === 1
          : schedule.kind === "every" && schedule.everyMs === 7 * DAY;
      if (!nextRunAt || !once) return text;
      return `${day(nextRunAt, { weekday: "short" })} ${timeText(nextRunAt)}`;
    }
    case "monthly":
    case "once":
      return nextRunAt
        ? `${day(nextRunAt, { day: "numeric", month: "short" })}, ${timeText(nextRunAt)}`
        : text;
    case "other":
      return text;
  }
}

/** Where a task sits among those of its rhythm: more often first, else by its time of day or week. */
function place(task: ScheduledTask): number {
  const { schedule, nextRunAt } = task;
  const rhythm = rhythmOf(task);
  if (rhythm === "hour" || rhythm === "day") {
    if (schedule.kind === "every") return schedule.everyMs;
    return schedule.kind === "cron" ? DAY / (cronShape(schedule.expr)?.perDay ?? 1) : DAY;
  }
  if (!nextRunAt || schedule.kind === "other") return Infinity;
  if (rhythm === "once") return nextRunAt;
  const at = new Date(nextRunAt);
  const minutes = at.getHours() * 60 + at.getMinutes();
  // Its day only when that's always the same one, or a run would move the row.
  if (schedule.kind === "every") {
    if (schedule.everyMs === DAY) return minutes;
    return schedule.everyMs === 7 * DAY ? ((at.getDay() + 6) % 7) * 24 * 60 + minutes : Infinity;
  }
  const shape = schedule.kind === "cron" ? cronShape(schedule.expr) : null;
  if (!shape || rhythm === "daily") return minutes;
  const first =
    rhythm === "monthly"
      ? shape.monthDays[0]
      : Math.min(...shape.weekdays.map((weekday) => (weekday + 6) % 7));
  return first * 24 * 60 + minutes;
}

const inPlace = (a: ScheduledTask, b: ScheduledTask) => {
  const [before, after] = [place(a), place(b)];
  return before === after ? a.name.localeCompare(b.name) : before < after ? -1 : 1;
};

export type TaskGroup = { id: Rhythm | "paused"; title: string; tasks: ScheduledTask[] };

/** Paused by the user; one its agent paused still needs them. */
export const isPaused = (task: ScheduledTask) => !task.enabled && !task.autoPaused;

/** The list: tasks by how often they run, then those that are paused. */
export function taskGroups(tasks: ScheduledTask[]): TaskGroup[] {
  const on = tasks.filter((task) => !isPaused(task)).sort(inPlace);
  return [
    ...RHYTHMS.map((rhythm) => ({
      ...rhythm,
      tasks: on.filter((task) => rhythmOf(task) === rhythm.id),
    })),
    {
      id: "paused" as const,
      title: "Paused",
      tasks: tasks.filter(isPaused).sort((a, b) => a.name.localeCompare(b.name)),
    },
  ].filter((group) => group.tasks.length > 0);
}

/** What agents answer when they have nothing to say. */
const NOTHING = /^\W*(NO_REPLY|HEARTBEAT_OK)\W*$/;

const plain = (line: string) =>
  line
    .replace(/^\s*(?:[-*+]|\d+[.)]|>|#{1,6})\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)(.+?)\1/g, "$2")
    .trim();

const isJson = (text: string) => {
  if (!/^\s*[{[]/.test(text)) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** A result in one line: its first sentence or point, without the Markdown; null when it has none. */
export function resultLine(text: string): string | null {
  if (NOTHING.test(text) || isJson(text)) return null;
  const lines = text
    .replace(/^\s*(```|~~~)[^]*?^\s*\1.*$/gm, "")
    .split("\n")
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  const isTable = (line: string) => /^\s*\|/.test(line);
  const says = lines.find((line) => !isHeading(line) && !isTable(line)) ?? lines[0];
  if (!says) return null;
  const cells = says.split("|").map((cell) => cell.trim());
  return plain(isTable(says) ? cells.filter(Boolean).join(" · ") : says) || null;
}

/** "# Report", "**Report**" or "Report:" over what it says. */
const isHeading = (line: string) =>
  /^\s*#{1,6}\s/.test(line) ||
  /^\s*(\*\*|__)[^*_]+\1:?\s*$/.test(line) ||
  /:(\*\*|__)?\s*$/.test(line);

/** A run that chose to say nothing. One without a summary may still have written something: its transcript says. */
export const isQuiet = (run: TaskRun) =>
  run.status !== "error" &&
  (run.status === "skipped" || run.silent === true || NOTHING.test(run.summary ?? ""));

export const runLine = (run: TaskRun): string =>
  run.status === "error"
    ? (run.error ?? "It failed.")
    : ((run.summary && resultLine(run.summary)) ?? "Done");

export type TaskOutcome = {
  kind: "problem" | "result" | "quiet" | "loading";
  text: string;
  /** When it was said. */
  at?: number;
  /** The run that said it. */
  run?: TaskRun;
};

/** What a task last had to say: what's wrong with it, else its latest result. `runs` is null when they can't be read. */
export function taskOutcome(task: ScheduledTask, runs: TaskRun[] | null | undefined): TaskOutcome {
  const problem = isPaused(task) ? null : taskProblem(task);
  if (problem) return { kind: "problem", text: problem, at: task.lastRun?.at };
  const run = runs?.find((run) => run.status === "ok" && !isQuiet(run));
  if (run) return { kind: "result", text: runLine(run), at: run.at, run };
  const at = task.lastRun?.at ?? runs?.[0]?.at;
  if (runs === null) return { kind: "quiet", text: "Couldn't read what it said", at };
  if (!at) return { kind: "quiet", text: runs ? "No runs yet" : "" };
  return runs
    ? { kind: "quiet", text: "Nothing to report", at }
    : { kind: "loading", text: "", at };
}

export type TaskProblem = { title: string; detail: string; tasks: ScheduledTask[] };

/** What needs the user, one per cause: an expired sign-in that fails three tasks is one problem. */
export function taskProblems(
  tasks: ScheduledTask[],
  agentName: (provider: string, agent?: string) => string,
): TaskProblem[] {
  const causes = new Map<string, ScheduledTask[]>();
  for (const task of tasks.filter((t) => needsAttention(t) && !isPaused(t))) {
    const cause = [agentKey(task), Boolean(task.autoPaused), taskProblem(task)].join("\n");
    causes.set(cause, [...(causes.get(cause) ?? []), task]);
  }
  return [...causes.values()].map((same) => {
    const [task] = same;
    const what = task.autoPaused
      ? ["paused itself", "paused themselves"]
      : task.lastRun?.status === "error"
        ? ["failed", "failed"]
        : ["can't send its results", "can't send their results"];
    return {
      title:
        same.length === 1
          ? `${task.name} ${what[0]}`
          : `${same.length} of ${agentName(task.provider, task.agent)}'s tasks ${what[1]}`,
      detail: taskProblem(task) ?? "",
      tasks: same,
    };
  });
}

export type OverviewFilter = {
  agent: string | null;
  /** Only what's new, and what was when it was chosen: a task opened from it stays in the list. */
  fresh: ReadonlySet<string> | null;
  search: string;
};
export const SHOW_ALL: OverviewFilter = { agent: null, fresh: null, search: "" };
export const showsAll = (filter: OverviewFilter) =>
  filter.agent === null && !filter.fresh && !filter.search.trim();

export const inOverview = (
  task: ScheduledTask,
  filter: OverviewFilter,
  about: { agent: string; outcome: TaskOutcome; isNew: boolean },
) =>
  (filter.agent === null || agentKey(task) === filter.agent) &&
  (!filter.fresh || about.isNew || filter.fresh.has(keyOf(task))) &&
  [task.name, about.agent, about.outcome.text]
    .join("\n")
    .toLowerCase()
    .includes(filter.search.trim().toLowerCase());

export const taskKeys = (groups: TaskGroup[]) =>
  groups.flatMap((group) => group.tasks.map((task) => keyOf(task)));
