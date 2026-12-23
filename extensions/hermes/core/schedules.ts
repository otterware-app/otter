/**
 * Hermes's cron jobs (/api/jobs) as scheduled tasks. Each run is a session of its own (source
 * "cron"), so its past runs and their transcripts are its cron sessions. Results come to Otter
 * through its plugin when Hermes has it (deliver "otter"); without it, a job that keeps its results
 * on Hermes (deliver "local") has Otter read them (deliveries.ts), unless Otter was told to leave
 * them there (`mutedJobs`, Otter's own setting: Hermes has no "nowhere").
 */

import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { HttpClientRequest } from "effect/http";
import * as Option from "effect/Option";
import { readableItems } from "@otter/shared/schema";

import {
  evaluate,
  saveAgentSettings,
  type AgentContext,
  type AgentId,
  type ChatSessionMessage,
  type ScheduleSupport,
} from "@otter/core/extension-kit";
import type {
  DeliveryChannel,
  ScheduledTask,
  ScheduledTaskInput,
  TaskRun,
} from "@otter/contracts/scheduled";

import {
  answer,
  json,
  connectedPlatforms,
  listSessions,
  requireReady,
  sessionMessages,
  toMillis,
  type RawSession,
  type Ready,
  ok,
  timeout,
  field,
  readError,
  hermesFailure,
  refusal,
} from "./http.ts";
import type { HermesSettings } from "./settings.ts";

const flag = S.optional(S.Boolean).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const jobSchema = S.Struct({
  id: S.String,
  name: field,
  prompt: field,
  schedule: S.optional(
    S.Struct({
      kind: field,
      expr: field,
      minutes: S.optional(S.Finite).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
      run_at: field,
      display: field,
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  schedule_display: field,
  timezone: field,
  enabled: flag,
  state: field,
  next_run_at: field,
  last_run_at: field,
  last_status: field,
  last_error: field,
  deliver: field,
  no_agent: flag,
});
export type HermesJob = typeof jobSchema.Type;
const oneJob = S.Struct({ job: jobSchema });
const madeJob = S.Struct({
  job: S.optional(S.NullOr(jobSchema)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
const jobsSchema = S.Struct({ jobs: readableItems(jobSchema) });

const time = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? undefined : at;
};

const muted = (settings: Pick<HermesSettings, "mutedJobs">) =>
  new Set((settings.mutedJobs ?? "").split(",").filter(Boolean));

/** Its results stay on Hermes, where Otter reads them. */
const keepsResults = (job: HermesJob) => (job.deliver ?? "local") === "local";

export const toOtter = (job: HermesJob, settings: Pick<HermesSettings, "mutedJobs">) =>
  keepsResults(job) && !muted(settings).has(job.id);

function scheduleOf(
  schedule: NonNullable<HermesJob["schedule"]>,
  job: HermesJob,
): ScheduledTask["schedule"] {
  const { kind, expr, minutes, run_at, display } = schedule;
  if (kind === "cron" && expr)
    return { kind: "cron", expr, ...(job.timezone ? { tz: job.timezone } : {}) };
  if (kind === "interval" && minutes) return { kind: "every", everyMs: minutes * 60_000 };
  if (kind === "once" && run_at) return { kind: "at", at: run_at };
  return { kind: "other", text: job.schedule_display ?? display ?? "On its own schedule" };
}

function lastRunOf({ last_run_at, last_status, last_error }: HermesJob): ScheduledTask["lastRun"] {
  const at = time(last_run_at);
  if (!at || !last_status) return undefined;
  const failed = last_status === "error" || last_status === "failed";
  if (!failed) return { at, status: "ok" };
  return { at, status: "error", ...(last_error ? { error: last_error } : {}) };
}

/** A Hermes cron job (GET /api/jobs) as a scheduled task of the agent `agent`. */
export function hermesTask(
  job: HermesJob,
  agent: AgentId,
  settings: Pick<HermesSettings, "mutedJobs"> = {},
): ScheduledTask {
  const enabled = job.enabled !== false && job.state !== "paused";
  const nextRunAt = enabled ? time(job.next_run_at) : undefined;
  const lastRun = lastRunOf(job);
  return {
    provider: agent,
    id: job.id,
    name: job.name || job.id,
    ...(job.prompt && !job.no_agent ? { prompt: job.prompt } : {}),
    schedule: scheduleOf(job.schedule ?? {}, job),
    enabled,
    running: job.state === "running",
    ...(nextRunAt ? { nextRunAt } : {}),
    ...(lastRun ? { lastRun } : {}),
    delivery: deliveryOf(job, settings),
  };
}

const label = (platform: string) =>
  platform
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

function deliveryOf(
  job: HermesJob,
  settings: Pick<HermesSettings, "mutedJobs">,
): ScheduledTask["delivery"] {
  const deliver = job.deliver ?? "local";
  if (deliver === "local")
    return toOtter(job, settings) ? { kind: "otter", chat: "new" } : { kind: "none" };
  if (deliver === "otter") return { kind: "otter", chat: "new" };
  if (deliver.startsWith("otter:")) return { kind: "otter", chat: "one" };
  const [platform, to] = deliver.split(/:(.*)/s);
  if (to && !deliver.includes(","))
    return { kind: "channel", channel: platform, label: label(platform), to };
  return {
    kind: "elsewhere",
    label: deliver === "origin" ? "where it was set up" : deliver.split(",").map(label).join(", "),
  };
}

/** Its own API server and Otter aside, the platforms results can go to. */
function channelsOf(platforms: string[]): DeliveryChannel[] {
  return platforms
    .filter((p) => p !== "api_server" && p !== "otter")
    .map((id) => ({ id, label: label(id), accounts: [] }));
}

/** A schedule in words Hermes parses (`hermes cron`'s): a cron expression, `every 90m`, an ISO time. */
export function hermesSchedule(schedule: ScheduledTaskInput["schedule"]): string {
  if (schedule.kind === "cron") return schedule.expr;
  if (schedule.kind === "every")
    return `every ${Math.max(1, Math.round(schedule.everyMs / 60_000))}m`;
  return schedule.at;
}

const JOBS_TIMEOUT_MS = 10_000;

const jobsRequest = Effect.fnUntraced(function* (
  ready: Ready,
  request: HttpClientRequest.HttpClientRequest,
) {
  const response = yield* ready.client.execute(request);
  if (!ok(response)) {
    const message = yield* readError(response, `Hermes answered ${response.status}.`);
    const failure = yield* hermesFailure(response, message);
    if (failure._tag === "ProviderNotFound" && request.url !== "/api/jobs")
      return yield* refusal(response, "That task is gone from Hermes.");
    if (failure._tag === "ProviderNotFound" || failure.code === "NOT_IMPLEMENTED")
      return yield* refusal(
        response,
        "This Hermes doesn't run scheduled tasks. Update it to manage them here.",
      );
    return yield* failure;
  }
  return response;
});

function readJobs<A>(
  ready: Ready,
  request: HttpClientRequest.HttpClientRequest,
  schema: S.ConstraintDecoder<A>,
) {
  return jobsRequest(ready, request).pipe(
    Effect.flatMap((response) => answer(response, schema)),
    Effect.scoped,
    timeout(JOBS_TIMEOUT_MS),
  );
}

function changeJob(ready: Ready, request: HttpClientRequest.HttpClientRequest) {
  return jobsRequest(ready, request).pipe(Effect.asVoid, Effect.scoped, timeout(JOBS_TIMEOUT_MS));
}

const jobPath = (id: string) => `/api/jobs/${encodeURIComponent(id)}`;
export const listJobs = (ready: Ready) =>
  readJobs(
    ready,
    HttpClientRequest.get("/api/jobs", { urlParams: { include_disabled: true } }),
    jobsSchema,
  );
const jobOfId = (ready: Ready, id: string) =>
  readJobs(ready, HttpClientRequest.get(jobPath(id)), oneJob);

const setMuted = Effect.fnUntraced(function* (
  agent: AgentId,
  settings: HermesSettings,
  id: string,
  on: boolean,
) {
  const ids = muted(settings);
  if (ids.has(id) === on) return;
  if (on) ids.add(id);
  else ids.delete(id);
  settings.mutedJobs = [...ids].join(",");
  yield* saveAgentSettings(agent, { mutedJobs: settings.mutedJobs });
});

/** Where results go, as Hermes takes it (straight to Otter when it has Otter's plugin); undefined leaves it. */
function deliverFor(input: ScheduledTaskInput, platforms: string[]): string | undefined {
  const to = input.resultsTo;
  if (!to) return undefined;
  if (to.kind === "new-chat") return platforms.includes("otter") ? "otter" : "local";
  if (to.kind === "off") return "local";
  if (to.kind === "channel") return `${to.channel}:${to.to}`;
  throw new Error("Hermes can't post results to a webhook.");
}

/** The job a cron session is a run of: by its id (`cron_<job>_<time>`), else its title (`<name> · <time>`). */
export function jobOf(session: RawSession, jobs: HermesJob[]): HermesJob | undefined {
  const id = String(session.id ?? "");
  const byId = jobs.find((j) => id.startsWith(`cron_${j.id}_`));
  if (byId) return byId;
  const title = String(session.title ?? "");
  return jobs.find((j) => {
    const name = (j.name ?? "").split(/\s+/).join(" ").slice(0, 60).trim();
    return name && title.startsWith(`${name} · `);
  });
}

export const SILENT = "[SILENT]";

/** What the run wrote you: its replies, without the prompt Hermes sent it. */
export function runReply(messages: ChatSessionMessage[]): ChatSessionMessage[] {
  return messages.filter((m) => m.role !== "user" && m.role !== "system");
}

/** Its final reply, which is what Hermes delivers. */
export const finalReply = (reply: ChatSessionMessage[]) =>
  reply.findLast((m) => m.role === "assistant" && m.text.trim())?.text.trim() ?? "";

function taskRun(session: RawSession): TaskRun {
  const at = toMillis(session.started_at);
  const ended = toMillis(session.ended_at);
  const failed = session.end_reason === "cron_incomplete_no_output";
  return {
    id: String(session.id),
    at,
    status: failed ? "error" : "ok",
    ...(ended > at ? { durationMs: ended - at } : {}),
    ...(failed ? { error: "It finished without a result." } : {}),
    ...(session.model ? { model: session.model } : {}),
  };
}

export function hermesSchedules({
  id: agent,
  secrets,
}: AgentContext): ScheduleSupport<HermesSettings> {
  const connected = (settings: HermesSettings) =>
    requireReady(settings, secrets).pipe(
      Effect.mapError(() => new Error("Connect it in Settings → Agents.")),
    );
  return {
    list(settings) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets).pipe(Effect.orElseSucceed(() => null));
        if (!ready) return null;
        const [{ jobs }, platforms] = yield* Effect.all(
          [listJobs(ready), connectedPlatforms(ready)],
          { concurrency: 2 },
        );
        return {
          tasks: jobs.map((job) => hermesTask(job, agent, settings)),
          channels: channelsOf(platforms),
          can: {
            create: true,
            deliverToOtter: true,
            webhooks: false,
            history: true,
            timeZones: false,
          },
        };
      });
    },
    save(settings, id, input) {
      return Effect.gen(function* () {
        const ready = yield* connected(settings);
        const platforms =
          input.resultsTo?.kind === "new-chat" ? yield* connectedPlatforms(ready) : [];
        const deliver = yield* evaluate(() => deliverFor(input, platforms));
        const body = {
          name: input.name,
          schedule: hermesSchedule(input.schedule),
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(deliver ? { deliver } : {}),
        };
        let saved = id;
        if (id) {
          // Hermes works out the next run again whenever it's sent a schedule: only a new one.
          const { job } = yield* jobOfId(ready, id);
          const current = hermesTask(job, agent).schedule;
          const same = current.kind !== "other" && hermesSchedule(current) === body.schedule;
          const { schedule: _schedule, ...rest } = body;
          yield* changeJob(
            ready,
            HttpClientRequest.patch(jobPath(id), { body: yield* json(same ? rest : body) }),
          );
        } else {
          const request = HttpClientRequest.post("/api/jobs", {
            body: yield* json({ ...body, deliver: deliver ?? "local" }),
          });
          const made = yield* readJobs(ready, request, S.NullOr(madeJob));
          saved = made?.job?.id ?? "";
        }
        if (saved && input.resultsTo)
          yield* setMuted(agent, settings, saved, input.resultsTo.kind === "off");
        return saved ?? "";
      });
    },
    setEnabled(settings, id, enabled) {
      return Effect.gen(function* () {
        yield* changeJob(
          yield* connected(settings),
          HttpClientRequest.post(`${jobPath(id)}/${enabled ? "resume" : "pause"}`),
        );
      });
    },
    runNow(settings, id) {
      return Effect.gen(function* () {
        yield* changeJob(yield* connected(settings), HttpClientRequest.post(`${jobPath(id)}/run`));
      });
    },
    remove(settings, id) {
      return Effect.gen(function* () {
        yield* changeJob(yield* connected(settings), HttpClientRequest.delete(jobPath(id)));
        yield* setMuted(agent, settings, id, false);
      });
    },
    runs(settings, id, limit) {
      return Effect.gen(function* () {
        const ready = yield* requireReady(settings, secrets);
        const [sessions, { job }] = yield* Effect.all(
          [listSessions(ready, 200, "cron"), jobOfId(ready, id)],
          { concurrency: 2 },
        );
        return sessions
          .filter((s) => s.ended_at && jobOf(s, [job]))
          .slice(0, limit)
          .map(taskRun);
      });
    },
    runTranscript(settings, _id, runId) {
      return Effect.gen(function* () {
        return runReply(yield* sessionMessages(yield* requireReady(settings, secrets), runId));
      });
    },
  };
}
