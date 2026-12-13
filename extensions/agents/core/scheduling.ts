import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { measure } from "@otter/shared/error-reports";
import {
  type AgentScheduledTasks,
  type ChannelTarget,
  type ScheduledTaskInput,
  type TaskModels,
  type TaskRun,
} from "@otter/contracts/scheduled";
import { logger } from "@otter/runtime/logger";
import { type AgentId, type ChatSessionMessage } from "@otter/contracts/agent-provider";
import { captureAgent, runnable, agentOf } from "./providers.ts";

async function scheduler(id: AgentId) {
  const { provider, settings, entry } = await agentOf(id);
  if (!provider.schedules) throw new Error(`${entry.name} doesn't run scheduled tasks.`);
  return { schedules: provider.schedules, settings, kind: entry.kind };
}

/** Every enabled agent's scheduled tasks; one that can't be reached says so without hiding the rest. */
export const listScheduledTasks = Effect.gen(function* () {
  const available = runnable().map(captureAgent);
  const listed = yield* Effect.forEach(
    available,
    ({ entry, settings, start, current }) =>
      Effect.gen(function* () {
        if (!settings.enabled) return null;
        const schedules = start()?.schedules;
        if (!schedules) return null;
        const result = yield* Effect.result(attempt(() => schedules.list(settings)));
        if (!current()) return null;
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
  return listed.flatMap((agent, index) => (agent && available[index]!.current() ? [agent] : []));
});

export async function saveScheduledTask(
  agent: AgentId,
  id: string | null,
  input: ScheduledTaskInput,
): Promise<string> {
  const { schedules, settings } = await scheduler(agent);
  return schedules.save(settings, id, input);
}

export async function setScheduledTaskEnabled(agent: AgentId, id: string, enabled: boolean) {
  const { schedules, settings } = await scheduler(agent);
  await schedules.setEnabled(settings, id, enabled);
}

export async function runScheduledTask(agent: AgentId, id: string): Promise<void> {
  const { schedules, settings, kind } = await scheduler(agent);
  await measure(`${kind} scheduled run`, "agent.scheduled", () => schedules.runNow(settings, id), {
    agent: kind,
  });
}

export async function deleteScheduledTask(agent: AgentId, id: string): Promise<void> {
  const { schedules, settings } = await scheduler(agent);
  await schedules.remove(settings, id);
}

export async function scheduledTaskRuns(
  agent: AgentId,
  id: string,
  limit: number,
): Promise<TaskRun[]> {
  const { schedules, settings } = await scheduler(agent);
  return schedules.runs ? schedules.runs(settings, id, limit) : [];
}

export async function scheduledTargets(
  agent: AgentId,
  ownAgent: string,
  channel: string,
): Promise<ChannelTarget[]> {
  const { schedules, settings } = await scheduler(agent);
  return schedules.targets ? schedules.targets(settings, ownAgent, channel) : [];
}

export async function scheduledModels(agent: AgentId, ownAgent: string): Promise<TaskModels> {
  const { schedules, settings } = await scheduler(agent);
  return schedules.models ? schedules.models(settings, ownAgent) : { models: [] };
}

export async function scheduledRunTranscript(
  agent: AgentId,
  id: string,
  runId: string,
): Promise<ChatSessionMessage[]> {
  const { schedules, settings } = await scheduler(agent);
  return schedules.runTranscript ? schedules.runTranscript(settings, id, runId) : [];
}
