import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import type { ResultsTo, ScheduledTaskInput } from "@otter/contracts/scheduled";

import * as scheduling from "../scheduling.ts";
import {
  validated,
  command,
  isObject,
  providerOf,
  required,
  text,
  type AgentHandlers,
} from "./input.ts";

const MAX_TASK_NAME = 200;
const MAX_TASK_PROMPT = 5000;

const taskId = (id: unknown) => required(id, "A task id is required.");

function resultsToOf(raw: unknown): ResultsTo {
  const missing = "Choose where its results go.";
  if (!isObject(raw)) throw new Error(missing);
  switch (raw.kind) {
    case "new-chat":
    case "off":
      return { kind: raw.kind };
    case "channel": {
      const channel = required(raw.channel, missing);
      const to = required(raw.to, "Say who on it gets the results.");
      const accountId =
        raw.accountId === undefined
          ? undefined
          : required(raw.accountId, "Choose an account for the results.");
      return { kind: "channel", channel, to, ...(accountId ? { accountId } : {}) };
    }
    case "webhook": {
      const url = text(raw.url);
      if (!/^https?:\/\//i.test(url) || !URL.canParse(url))
        throw new Error("A webhook needs an http(s) address.");
      return { kind: "webhook", url };
    }
    default:
      throw new Error(missing);
  }
}

// An edit can keep the gateway's existing interval, past run or extended cron expression.
function scheduleOf(raw: unknown, editing: boolean, now: number): ScheduledTaskInput["schedule"] {
  const missing = "Choose when it runs.";
  if (!isObject(raw)) throw new Error(missing);
  switch (raw.kind) {
    case "cron": {
      const expr = required(raw.expr, missing);
      const fields = expr.split(/\s+/).length;
      if (fields < 5) throw new Error("That cron expression is incomplete.");
      if (!editing && fields > 6) throw new Error("A cron expression has five or six fields.");
      if (raw.tz !== undefined && typeof raw.tz !== "string") throw new Error("Invalid time zone.");
      const tz = text(raw.tz);
      return { kind: "cron", expr, ...(tz ? { tz } : {}) };
    }
    case "every": {
      const ms = raw.everyMs;
      if (typeof ms !== "number" || ms < (editing ? 1000 : 60_000)) throw new Error(missing);
      const everyMs = Math.round(ms);
      if (!Number.isSafeInteger(everyMs) || !Number.isFinite(new Date(now + everyMs).getTime()))
        throw new Error(missing);
      return { kind: "every", everyMs };
    }
    case "at": {
      const at = Date.parse(text(raw.at));
      if (!Number.isFinite(at)) throw new Error(missing);
      if (!editing && at <= now) throw new Error("Pick a time in the future.");
      return { kind: "at", at: new Date(at).toISOString() };
    }
    default:
      throw new Error(missing);
  }
}

export function scheduledTaskInputOf(
  raw: unknown,
  now: number,
  editing = false,
): ScheduledTaskInput {
  if (!isObject(raw)) throw new Error("Give the task a name.");
  const name = required(raw.name, "Give the task a name.");
  if (name.length > MAX_TASK_NAME) throw new Error("That name is too long.");
  const task: ScheduledTaskInput = { name, schedule: scheduleOf(raw.schedule, editing, now) };
  if (raw.prompt !== undefined) {
    const prompt = required(raw.prompt, "Say what the agent should do.");
    if (prompt.length > MAX_TASK_PROMPT) throw new Error("That's too long for a task.");
    task.prompt = prompt;
  }
  if (raw.agent !== undefined) task.agent = required(raw.agent, "Choose an agent.");
  if (raw.resultsTo !== undefined) task.resultsTo = resultsToOf(raw.resultsTo);
  if (raw.model !== undefined)
    task.model = raw.model === null ? null : required(raw.model, "Choose a model.");
  if (raw.revision !== undefined)
    task.revision = required(raw.revision, "A task revision is required.");
  return task;
}

export const scheduledOperations = {
  scheduled: () => scheduling.listScheduledTasks,
  saveScheduled: (p) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      validated(() => {
        const provider = providerOf(p);
        const id = p.id === null ? null : taskId(p.id);
        const task = scheduledTaskInputOf(p.task, now, id !== null);
        return Effect.map(scheduling.saveScheduledTask(provider, id, task), (id) => ({ id }));
      }),
    ),
  setScheduledEnabled: (p) =>
    command(() => {
      const provider = providerOf(p);
      const id = taskId(p.id);
      if (typeof p.enabled !== "boolean") throw new Error("Choose whether the task is enabled.");
      return scheduling.setScheduledTaskEnabled(provider, id, p.enabled);
    }),
  runScheduled: (p) => command(() => scheduling.runScheduledTask(providerOf(p), taskId(p.id))),
  deleteScheduled: (p) =>
    command(() => scheduling.deleteScheduledTask(providerOf(p), taskId(p.id))),
  scheduledRuns: (p) =>
    validated(() => {
      const provider = providerOf(p);
      const limit =
        Number.isFinite(p.limit) && p.limit !== 0
          ? Math.min(Math.max(Math.trunc(p.limit), 1), 100)
          : 20;
      return scheduling.scheduledTaskRuns(provider, taskId(p.id), limit);
    }),
  scheduledTargets: (p) =>
    validated(() => {
      const channel = text(p?.channel);
      return channel
        ? scheduling.scheduledTargets(providerOf(p), text(p.agent), channel)
        : Effect.succeed([]);
    }),
  scheduledModels: (p) => validated(() => scheduling.scheduledModels(providerOf(p), text(p.agent))),
  scheduledRunTranscript: (p) =>
    validated(() =>
      scheduling.scheduledRunTranscript(
        providerOf(p),
        taskId(p.id),
        required(p.runId, "A run id is required."),
      ),
    ),
} satisfies AgentHandlers;
