import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";

const task = {
  provider: "openclaw",
  id: "brief",
  name: "Brief",
  schedule: { kind: "cron", expr: "0 8 * * *" },
  enabled: true,
  running: false,
  delivery: { kind: "none" },
};
const can = { create: true, deliverToOtter: true, history: true, timeZones: true };
const save = vi.fn(() => Effect.succeed("brief"));
const kind = (name: string, provider: object, enabled = true) => ({
  kind: name,
  displayName: name,
  defaults: { enabled, model: "" },
  create: () => provider,
});
const types = new Map<string, unknown>([
  [
    "openclaw",
    kind("openclaw", { schedules: { list: () => evaluate(() => ({ tasks: [task], can })), save } }),
  ],
  [
    "hermes",
    kind("hermes", {
      schedules: {
        list: () =>
          evaluate(() => {
            throw new Error("Can't reach Hermes.");
          }),
      },
    }),
  ],
  ["unset", kind("unset", { schedules: { list: () => evaluate(() => null) } })],
  ["off", kind("off", { schedules: { list: vi.fn() } }, false)],
  ["claude", kind("claude", {})],
]);
const entry = (id: string, kindName: string, name: string) => ({
  id,
  kind: kindName,
  name,
  settings: {},
});
const agents = [
  entry("home", "openclaw", "Home"),
  entry("brokk", "hermes", "brokk"),
  entry("u", "unset", "Unset"),
  entry("o", "off", "Off"),
  entry("cc", "claude", "Claude Code"),
  entry("gone", "uninstalled", "Elsewhere"),
];
vi.mock("@otter/runtime/extensions", () => ({ registeredAgents: () => types }));
const failure = vi.fn();
vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn(), failure } }));
vi.mock("./settings.ts", () => ({
  agentSecrets: () => ({}),
  getAgentEntry: (id: string) => Effect.sync(() => agents.find((agent) => agent.id === id)),
  agentNow: (id: string) => agents.find((agent) => agent.id === id),
  getProviderSettings: Effect.sync(() => ({ selected: "home", agents })),
}));

const { listScheduledTasks, saveScheduledTask, runScheduledTask } = await import("./scheduling.ts");
const { scheduledTaskInputOf: parseTask } = await import("./operations/scheduled.ts");
const now = Date.parse("2026-03-01T10:00:00Z");
const scheduledTaskInputOf = (task: unknown, editing = false) => parseTask(task, now, editing);

describe("scheduled tasks across agents", () => {
  it("lists each enabled, set-up agent that schedules, and says which couldn't be read", async () => {
    expect(await Effect.runPromise(listScheduledTasks)).toEqual([
      { provider: "home", tasks: [{ ...task, provider: "home" }], can },
      {
        provider: "brokk",
        tasks: [],
        error: "Can't reach Hermes.",
        channels: [],
        can: {
          create: false,
          deliverToOtter: false,
          webhooks: false,
          history: false,
          timeZones: false,
        },
      },
    ]);
    expect(failure).toHaveBeenCalledWith(
      "agent",
      "Couldn't list an agent's scheduled tasks",
      new Error("Can't reach Hermes."),
      { agent: "hermes", phase: "schedule" },
    );
  });

  it("routes a change to its agent", async () => {
    const input = {
      name: "Brief",
      prompt: "Go",
      schedule: { kind: "every", everyMs: 60_000 },
    } as const;
    await Effect.runPromise(saveScheduledTask("home", "brief", input));
    expect(save).toHaveBeenCalledWith({ enabled: true, model: "" }, "brief", input);
    await expect(Effect.runPromise(runScheduledTask("cc", "x"))).rejects.toThrow(
      "Claude Code doesn't run scheduled tasks.",
    );
    await expect(Effect.runPromise(runScheduledTask("gone", "x"))).rejects.toThrow(
      "isn't on this device",
    );
  });
});

describe("a task as the app sends it", () => {
  const future = new Date(now + 3_600_000).toISOString();

  it("is cleaned up", () => {
    expect(
      scheduledTaskInputOf({
        name: "  Brief ",
        prompt: " Go ",
        schedule: { kind: "cron", expr: " 0 8 * * 1-5 ", tz: "Europe/Paris" },
        agent: "rowan",
        resultsTo: { kind: "new-chat" },
        extra: "ignored",
      }),
    ).toEqual({
      name: "Brief",
      prompt: "Go",
      schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "Europe/Paris" },
      agent: "rowan",
      resultsTo: { kind: "new-chat" },
    });
    expect(scheduledTaskInputOf({ name: "x", schedule: { kind: "at", at: future } })).toEqual({
      name: "x",
      schedule: { kind: "at", at: future },
    });
  });

  it("keeps, on an edit, a schedule the app wouldn't let you pick", () => {
    expect(
      scheduledTaskInputOf({ name: "x", schedule: { kind: "every", everyMs: 30_000 } }, true)
        .schedule,
    ).toEqual({ kind: "every", everyMs: 30_000 });
    expect(
      scheduledTaskInputOf(
        { name: "x", schedule: { kind: "at", at: "2001-01-01T00:00:00Z" } },
        true,
      ).schedule,
    ).toEqual({ kind: "at", at: "2001-01-01T00:00:00.000Z" });
  });

  it("says where results go only when that's complete", () => {
    const base = { name: "x", schedule: { kind: "every", everyMs: 60_000 } };
    expect(
      scheduledTaskInputOf({
        ...base,
        resultsTo: { kind: "channel", channel: " slack ", to: " channel:C1 ", accountId: "work" },
      }).resultsTo,
    ).toEqual({ kind: "channel", channel: "slack", to: "channel:C1", accountId: "work" });
    expect(
      scheduledTaskInputOf({ ...base, resultsTo: { kind: "webhook", url: "https://h.io/x" } })
        .resultsTo,
    ).toEqual({ kind: "webhook", url: "https://h.io/x" });
    expect(() =>
      scheduledTaskInputOf({ ...base, resultsTo: { kind: "channel", channel: "slack", to: "" } }),
    ).toThrow(/who on it/);
    expect(() =>
      scheduledTaskInputOf({ ...base, resultsTo: { kind: "webhook", url: "ftp://h.io" } }),
    ).toThrow(/http/);
    expect(() => scheduledTaskInputOf({ ...base, resultsTo: "off" })).toThrow(/where its results/);
  });

  it("gives it a model of its own, takes it back, or leaves it", () => {
    const base = { name: "x", schedule: { kind: "every", everyMs: 60_000 } };
    expect(scheduledTaskInputOf({ ...base, model: " openai/gpt-6.2-sol " }).model).toBe(
      "openai/gpt-6.2-sol",
    );
    expect(scheduledTaskInputOf({ ...base, model: null }).model).toBeNull();
    expect(scheduledTaskInputOf(base)).not.toHaveProperty("model");
  });

  it.each([Infinity, -Infinity, NaN, Number.MAX_SAFE_INTEGER, 1e30, "60000", false])(
    "rejects an interval outside the timestamp range or of the wrong type (%#)",
    (everyMs) => {
      const task = { name: "x", schedule: { kind: "every", everyMs } };
      expect(() => scheduledTaskInputOf(task)).toThrow(/when it runs/);
      expect(() => scheduledTaskInputOf(task, true)).toThrow(/when it runs/);
    },
  );

  it("preserves the interval boundaries and the gateway's cron on an edit", () => {
    const every = (everyMs: number, editing = false) =>
      scheduledTaskInputOf({ name: "x", schedule: { kind: "every", everyMs } }, editing).schedule;
    expect(every(60_000)).toEqual({ kind: "every", everyMs: 60_000 });
    expect(every(1_000, true)).toEqual({ kind: "every", everyMs: 1_000 });
    expect(() => every(59_999.9)).toThrow(/when it runs/);
    expect(() => every(999.99, true)).toThrow(/when it runs/);
    const task = { name: "x", schedule: { kind: "cron", expr: "0 0 7 * * * 2030" } };
    expect(() => scheduledTaskInputOf(task)).toThrow(/cron/);
    expect(scheduledTaskInputOf(task, true)).toEqual(task);
  });

  it("does not mistake malformed edits for an omitted field", () => {
    const task = { name: "x", schedule: { kind: "every", everyMs: 60_000 } };
    expect(() => scheduledTaskInputOf({ ...task, prompt: 42 }, true)).toThrow(/agent/);
    expect(() => scheduledTaskInputOf({ ...task, revision: 42 }, true)).toThrow(/revision/);
    expect(() => scheduledTaskInputOf({ ...task, model: {} }, true)).toThrow(/model/);
    const resultsTo = { kind: "channel", channel: "slack", to: "general", accountId: 42 };
    expect(() => scheduledTaskInputOf({ ...task, resultsTo }, true)).toThrow(/account/);
    const schedule = { kind: "cron", expr: "0 7 * * *", tz: 42 };
    expect(() => scheduledTaskInputOf({ ...task, schedule }, true)).toThrow(/time zone/);
  });

  it("is refused when it can't run", () => {
    const at =
      (schedule: unknown, extra: Record<string, unknown> = {}) =>
      () =>
        scheduledTaskInputOf({ name: "x", prompt: "y", schedule, ...extra });
    expect(at({ kind: "cron", expr: "0 8 *" })).toThrow(/incomplete/);
    expect(at({ kind: "every", everyMs: 1000 })).toThrow(/when it runs/);
    expect(at({ kind: "at", at: "2001-01-01T00:00:00Z" })).toThrow(/future/);
    expect(at({ kind: "other", text: "x" })).toThrow(/when it runs/);
    expect(at({ kind: "cron", expr: "0 8 * * *" }, { name: " " })).toThrow(/name/);
    expect(at({ kind: "cron", expr: "0 8 * * *" }, { prompt: "  " })).toThrow(/should do/);
  });
});
