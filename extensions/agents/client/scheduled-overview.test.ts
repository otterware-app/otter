import type { ScheduledTask, TaskRun, TaskSchedule } from "@otter/contracts/scheduled";
import { describe, expect, it } from "vite-plus/test";
import {
  cadenceText,
  resultLine,
  rhythmOf,
  taskGroups,
  taskOutcome,
  taskProblems,
} from "./scheduled-overview.ts";
import { keepLastTasks } from "./agent-scheduled.ts";

const HOUR = 3_600_000;
const tuesday = new Date(2026, 11, 29, 11, 35).getTime();
const cron = (expr: string): TaskSchedule => ({ kind: "cron", expr, tz: "UTC" });
const every = (everyMs: number): TaskSchedule => ({ kind: "every", everyMs });

const task = (name: string, fields: Partial<ScheduledTask> = {}): ScheduledTask => ({
  provider: "studio",
  agent: "main",
  id: name,
  name,
  schedule: cron("0 8 * * *"),
  enabled: true,
  running: false,
  delivery: { kind: "none" },
  ...fields,
});
const run = (id: string, fields: Partial<TaskRun> = {}): TaskRun => ({
  id,
  at: tuesday,
  status: "ok",
  ...fields,
});

describe("rhythmOf", () => {
  it.each([
    ["4,19,34,49 * * * *", "hour"],
    ["*/15 9-17 * * 1-5", "hour"],
    ["35 * * * *", "day"],
    ["0 9,12,18 * * *", "day"],
    ["0 8 * * *", "daily"],
    ["0 8 * * MON-FRI", "daily"],
    ["0 0 8 * * *", "daily"],
    ["35 11 * * 2", "weekly"],
    ["0 9 * * 1,3,5", "weekly"],
    ["35 12 3 * *", "monthly"],
    ["0 9 1 1 *", "monthly"],
    ["@daily", "other"],
    ["0 25 * * *", "other"],
  ])("puts %s under %s", (expr, rhythm) => {
    expect(rhythmOf({ schedule: cron(expr) })).toBe(rhythm);
  });

  it("reads intervals, one-offs and what it can't", () => {
    expect(rhythmOf({ schedule: every(HOUR / 4) })).toBe("hour");
    expect(rhythmOf({ schedule: every(12 * HOUR) })).toBe("day");
    expect(rhythmOf({ schedule: every(24 * HOUR) })).toBe("daily");
    expect(rhythmOf({ schedule: every(168 * HOUR) })).toBe("weekly");
    expect(rhythmOf({ schedule: { kind: "at", at: "2027-01-01T00:00:00Z" } })).toBe("once");
    expect(rhythmOf({ schedule: { kind: "other", text: "On new mail" } })).toBe("other");
  });
});

it("says the cadence in a few words, at this device's time", () => {
  const time = new Date(tuesday).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const day = new Date(tuesday).toLocaleDateString(undefined, { weekday: "short" });
  const text = (schedule: TaskSchedule) => cadenceText(task("a", { schedule, nextRunAt: tuesday }));
  expect(text(cron("4,19,34,49 * * * *"))).toBe("Every 15 min");
  expect(text(every(12 * HOUR))).toBe("Every 12 h");
  expect(text(cron("35 * * * *"))).toBe("Hourly at :35");
  expect(text(cron("0 9,12,18 * * *"))).toBe("3 times a day");
  expect(text(cron("0 6 * * *"))).toBe(`Daily ${time}`);
  expect(text(cron("0 6 * * 1-5"))).toBe(`Weekdays ${time}`);
  expect(text(cron("0 6 * * 2"))).toBe(`${day} ${time}`);
});

it("groups by rhythm in an order that running doesn't change, with paused tasks last", () => {
  const at = (hour: number) => new Date(2026, 11, 29, hour).getTime();
  const groups = taskGroups([
    task("late", { nextRunAt: at(20) }),
    task("early", { nextRunAt: at(6) }),
    task("off", { enabled: false }),
    task("half-hourly", { schedule: every(HOUR / 2), nextRunAt: at(1) }),
    task("quarter-hourly", { schedule: every(HOUR / 4), nextRunAt: at(2) }),
    task("gave-up", { enabled: false, autoPaused: "3 failed runs" }),
  ]);
  expect(groups.map((group) => [group.id, group.tasks.map((t) => t.name)])).toEqual([
    ["hour", ["quarter-hourly", "half-hourly"]],
    ["daily", ["early", "late", "gave-up"]],
    ["paused", ["off"]],
  ]);
});

describe("resultLine", () => {
  it.each([
    ["Two need you.\nThe rest can wait.", "Two need you."],
    ["# Report\n\n- **Billing:** ships `today`", "Billing: ships today"],
    ["**Summary**\n\nSee [the PR](https://x.example/1).", "See the PR."],
    ["```json\n{}\n```\nAll four restored.", "All four restored."],
    ["| a | b |\n| - | - |\nOne row changed.", "One row changed."],
    ["## Nothing new", "Nothing new"],
    ["NO_REPLY", null],
    ['{"status":"ok"}', null],
    ["---", null],
  ])("reads %j as %j", (text, line) => {
    expect(resultLine(text)).toBe(line);
  });
});

describe("taskOutcome", () => {
  const lastRun = { at: tuesday, status: "ok" as const };

  it("is the latest run that said something", () => {
    const said = run("said", { summary: "One new error.", at: tuesday - HOUR });
    expect(
      taskOutcome(task("a", { lastRun }), [run("quiet", { summary: "NO_REPLY" }), said]),
    ).toEqual({ kind: "result", text: "One new error.", at: said.at, run: said });
  });

  it("tells nothing to report from never having run", () => {
    expect(taskOutcome(task("a", { lastRun }), [run("a", { silent: true })])).toMatchObject({
      kind: "quiet",
      text: "Nothing to report",
    });
    expect(taskOutcome(task("a"), []).text).toBe("No runs yet");
    expect(taskOutcome(task("a", { lastRun }), undefined).kind).toBe("loading");
  });

  it("is what's wrong, unless the user paused it", () => {
    const failed = { lastRun: { at: tuesday, status: "error" as const, error: "Signed out." } };
    expect(taskOutcome(task("a", failed), []).text).toBe("Signed out.");
    expect(taskOutcome(task("a", { ...failed, enabled: false }), []).kind).toBe("quiet");
  });
});

it("says one problem per cause", () => {
  const signedOut = { lastRun: { at: tuesday, status: "error" as const, error: "Signed out." } };
  const problems = taskProblems(
    [
      task("feed", signedOut),
      task("review", signedOut),
      task("other-agent", { ...signedOut, agent: "research" }),
      task("gave-up", { enabled: false, autoPaused: "3 failed runs" }),
      task("off", { ...signedOut, enabled: false }),
    ],
    (_provider, agent) => (agent === "main" ? "Molty" : "Scout"),
  );
  expect(problems.map(({ title, detail }) => [title, detail])).toEqual([
    ["2 of Molty's tasks failed", "Signed out."],
    ["other-agent failed", "Signed out."],
    ["gave-up paused itself", "3 failed runs"],
  ]);
});

it("keeps an agent's last tasks while it can't be reached", () => {
  const can = {
    create: true,
    deliverToOtter: true,
    webhooks: true,
    history: true,
    timeZones: true,
  };
  const before = [{ provider: "studio", tasks: [task("a")], channels: [], can }];
  const down = [{ provider: "studio", tasks: [], channels: [], can, error: "Timed out." }];
  expect(keepLastTasks(down, before)).toEqual([{ ...before[0], error: "Timed out." }]);
  expect(keepLastTasks(down, undefined)).toEqual(down);
});
