import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import {
  type AgentScheduledTasks,
  type ChannelTarget,
  type ScheduledTaskInput,
  type TaskModels,
  type TaskRun,
} from "@otter/contracts/scheduled";
import { logger } from "@otter/runtime/logger";
import { backendState } from "@otter/runtime/scope";
import { type AgentId, type ChatSessionMessage } from "@otter/contracts/agent-provider";
import { getProviderSettings } from "./settings.ts";
import { captureAgent, runnable, agentOf } from "./providers.ts";

const scheduler = Effect.fnUntraced(function* (id: AgentId) {
  const { provider, settings, entry } = yield* agentOf(id);
  if (!provider.schedules)
    return yield* Effect.fail(new Error(`${entry.name} doesn't run scheduled tasks.`));
  return { schedules: provider.schedules, settings, kind: entry.kind };
});

export const listScheduledTasks = Effect.gen(function* () {
  const available = runnable(yield* getProviderSettings).map(captureAgent);
  const listed = yield* Effect.forEach(
    available,
    ({ entry, settings, start, current }) =>
      Effect.gen(function* () {
        if (!settings.enabled) return null;
        const schedules = (yield* start)?.schedules;
        if (!schedules) return null;
        const result = yield* Effect.result(schedules.list(settings));
        if (!(yield* current)) return null;
        if (result._tag === "Success") {
          const found = result.success;
          return (
            found && {
              ...found,
              provider: entry.id,
              tasks: found.tasks.map((task) => ({ ...task, provider: entry.id })),
            }
          );
        }
        logger.failure("agent", "Couldn't list an agent's scheduled tasks", result.failure, {
          agent: entry.kind,
          phase: "schedule",
        });
        return {
          provider: entry.id,
          tasks: [],
          error: result.failure.message,
          channels: [],
          can: {
            create: false,
            deliverToOtter: false,
            webhooks: false,
            history: false,
            timeZones: false,
          },
        } satisfies AgentScheduledTasks;
      }),
    { concurrency: 4 },
  );
  const remaining: AgentScheduledTasks[] = [];
  for (const [index, agent] of listed.entries())
    if (agent && (yield* available[index]!.current)) remaining.push(agent);
  return remaining;
});

export const saveScheduledTask = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string | null,
  input: ScheduledTaskInput,
): Effect.fn.Return<string, Error> {
  const { schedules, settings } = yield* scheduler(agent);
  return yield* Effect.uninterruptible(schedules.save(settings, id, input));
});

export const setScheduledTaskEnabled = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string,
  enabled: boolean,
) {
  const { schedules, settings } = yield* scheduler(agent);
  yield* Effect.uninterruptible(schedules.setEnabled(settings, id, enabled));
});

export const runScheduledTask = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string,
): Effect.fn.Return<void, Error> {
  const { schedules, settings, kind } = yield* scheduler(agent);
  yield* schedules.runNow(settings, id).pipe(
    Effect.withSpan("agent.scheduled", {
      attributes: { "sentry.op": "agent.scheduled", agent: kind },
    }),
  );
});

export const deleteScheduledTask = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string,
): Effect.fn.Return<void, Error> {
  const { schedules, settings } = yield* scheduler(agent);
  yield* Effect.uninterruptible(schedules.remove(settings, id));
});

/** Scheduled asks for every task's runs at once: a few at a time reach the agents. */
const readingRuns = backendState(() => Semaphore.makeUnsafe(4));

export const scheduledTaskRuns = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string,
  limit: number,
): Effect.fn.Return<TaskRun[], Error> {
  const { schedules, settings } = yield* scheduler(agent);
  if (!schedules.runs) return [];
  return yield* Semaphore.withPermit(yield* readingRuns, schedules.runs(settings, id, limit));
});

export const scheduledTargets = Effect.fnUntraced(function* (
  agent: AgentId,
  ownAgent: string,
  channel: string,
): Effect.fn.Return<ChannelTarget[], Error> {
  const { schedules, settings } = yield* scheduler(agent);
  return schedules.targets ? yield* schedules.targets(settings, ownAgent, channel) : [];
});

export const scheduledModels = Effect.fnUntraced(function* (
  agent: AgentId,
  ownAgent: string,
): Effect.fn.Return<TaskModels, Error> {
  const { schedules, settings } = yield* scheduler(agent);
  return schedules.models ? yield* schedules.models(settings, ownAgent) : { models: [] };
});

export const scheduledRunTranscript = Effect.fnUntraced(function* (
  agent: AgentId,
  id: string,
  runId: string,
): Effect.fn.Return<ChatSessionMessage[], Error> {
  const { schedules, settings } = yield* scheduler(agent);
  return schedules.runTranscript ? yield* schedules.runTranscript(settings, id, runId) : [];
});
