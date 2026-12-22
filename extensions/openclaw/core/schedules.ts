import { readableRows, rowList } from "./rows.ts";
import { read, type Request, gatewayCode, CONNECT_PROBLEMS } from "./gateway.ts";
import { z } from "zod";
import * as Effect from "effect/Effect";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  DeliveryChannel,
  ResultsTo,
  ScheduledTask,
  ScheduledTaskInput,
  TaskDelivery,
  TaskModels,
  TaskRun,
  TaskSchedule,
} from "@otter/contracts/scheduled";

import { gatewayModels } from "./models.ts";

const optionalNumber = z.number().optional().catch(undefined);

const optionalBoolean = z.boolean().optional().catch(undefined);

const optionalString = z.string().optional().catch(undefined);

/** The gateway as the scheduler sees it: what it answers, what this device may do, its agents. */
export type CronGateway = {
  request: Request;
  scopes: string[];
  /** The Otter plugin is on the gateway, so `otter` is a channel jobs can deliver to. */
  otterChannel: boolean;
};

const runStatus = z.enum(["ok", "error", "skipped"]).optional().catch(undefined);
const jobSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  displayName: z.string().nullish().catch(undefined),
  declarationKey: z.string().nullish().catch(undefined),
  description: z.string().nullish().catch(undefined),
  agentId: z.string().nullish().catch(undefined),
  sessionKey: z.string().nullish().catch(undefined),
  sessionTarget: optionalString,
  enabled: z.boolean(),
  configRevision: optionalString,
  schedule: z.looseObject({ kind: z.string() }),
  payload: z.looseObject({ kind: z.string() }),
  delivery: z
    .union([z.looseObject({ mode: z.string() }), z.null()])
    .optional()
    .catch(undefined),
  failureAlert: z
    .union([z.literal(false), z.record(z.string(), z.unknown()), z.null()])
    .optional()
    .catch(undefined),
  trigger: z.unknown().optional(),
  state: z
    .object({
      nextRunAtMs: optionalNumber,
      runningAtMs: optionalNumber,
      lastRunAtMs: optionalNumber,
      lastRunStatus: runStatus,
      lastStatus: runStatus,
      lastError: optionalString,
      lastDiagnosticSummary: optionalString,
      lastDurationMs: optionalNumber,
      autoDisabled: z
        .object({ reason: z.string(), consecutiveErrors: z.number() })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
  nextRunAtMs: optionalNumber,
});
type Job = z.infer<typeof jobSchema>;

const runEntrySchema = z.object({
  ts: z.number(),
  runId: optionalString,
  runAtMs: optionalNumber,
  status: runStatus,
  error: optionalString,
  summary: optionalString,
  diagnostics: z.object({ summary: optionalString }).optional().catch(undefined),
  durationMs: optionalNumber,
  model: optionalString,
  delivered: optionalBoolean,
  deliveryStatus: optionalString,
  deliverySuppressionReason: optionalString,
  delivery: z
    .object({
      resolved: z
        .object({
          channel: optionalString,
          to: z.string().nullish().catch(undefined),
          ok: optionalBoolean,
          error: optionalString,
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});
type RunEntry = z.infer<typeof runEntrySchema>;

/** What the scheduler's channels are called (`channels.status`), by id. */
type ChannelLabels = Record<string, string>;

const ADMIN = "operator.admin";

/** Where a job sends its result in Otter: a new chat each time (`chat:new`) or one chat (`chat:<session key>`). */
const NEW_CHAT = "chat:new";

/** An Otter target as the gateway plugin reads it (`gateway/otter.js`): the chat it names, "new", or nothing. */
function otterTarget(to: unknown): { chat: string } | "new" | undefined {
  const target = typeof to === "string" ? to.trim().replace(/^otter:/, "") : "";
  if (target === NEW_CHAT || target === "owner") return "new";
  const sessionKey = target.startsWith("chat:") ? target.slice("chat:".length) : "";
  return sessionKey.startsWith("agent:") && sessionKey.split(":")[1]
    ? { chat: sessionKey }
    : undefined;
}

const NO_OTTER_CHAT = "It names no Otter chat to send to: choose where its results go.";

export const READ_ONLY =
  "Otter can see these but not change them: allow it full access to the gateway in Settings → Agents.";

/** OpenClaw's own jobs (`heartbeat:main`, `memory-core:…`): kept from its config, so not Otter's to edit. */
function managedBy(job: Job): string | undefined {
  const key = job.declarationKey;
  if (!key) return undefined;
  const owner = key.split(":")[0];
  return owner === "heartbeat" ? "OpenClaw's heartbeat" : `OpenClaw (${owner})`;
}

/** What a job asks, when it's a message a person wrote (not a plugin's internal marker). */
function promptOf(job: Job): string | undefined {
  const text =
    job.payload.kind === "agentTurn"
      ? job.payload.message
      : job.payload.kind === "systemEvent"
        ? job.payload.text
        : undefined;
  return typeof text === "string" && !text.startsWith("__openclaw_") ? text : undefined;
}

export function scheduleOf(schedule: Job["schedule"]): TaskSchedule {
  if (schedule.kind === "cron" && typeof schedule.expr === "string")
    return {
      kind: "cron",
      expr: schedule.expr,
      ...(typeof schedule.tz === "string" ? { tz: schedule.tz } : {}),
    };
  if (schedule.kind === "every" && typeof schedule.everyMs === "number")
    return { kind: "every", everyMs: schedule.everyMs };
  if (schedule.kind === "at" && typeof schedule.at === "string")
    return { kind: "at", at: schedule.at };
  if (schedule.kind === "on-exit")
    return { kind: "other", text: `When ${String(schedule.command)} exits` };
  if (schedule.kind === "stream")
    return { kind: "other", text: "When a command it watches prints" };
  if (schedule.kind === "event") return { kind: "other", text: "When an event it waits for comes" };
  return { kind: "other", text: schedule.kind };
}

const channelName = (channel: string) => channel.charAt(0).toUpperCase() + channel.slice(1);
const str = (value: unknown) =>
  typeof value === "string" && value
    ? value
    : typeof value === "number"
      ? String(value)
      : undefined;

/** The gateway's description of where a result would go: "announce -> telegram:123". */
const previewSchema = z.object({
  label: optionalString,
  detail: optionalString,
});
type Preview = z.infer<typeof previewSchema>;

export function deliveryOf(job: Job, labels: ChannelLabels = {}, preview?: Preview): TaskDelivery {
  const delivery = job.delivery;
  if (job.payload.kind === "heartbeat" || !delivery || delivery.mode === "none")
    return { kind: "none" };
  if (delivery.mode === "webhook") return { kind: "webhook", url: str(delivery.to) ?? "" };
  const channel = str(delivery.channel) ?? "last";
  if (channel === "otter") {
    const target = otterTarget(delivery.to);
    return target
      ? { kind: "otter", chat: target === "new" ? "new" : "one" }
      : { kind: "elsewhere", label: "Otter, with no chat named" };
  }
  // Where "last" goes now, as the gateway resolves it.
  const resolved =
    channel === "last" ? /^announce -> (?!last\b)(.+)$/.exec(preview?.label ?? "")?.[1] : undefined;
  const to = str(delivery.to) ?? resolved;
  const accountId = str(delivery.accountId);
  const threadId = str(delivery.threadId);
  return {
    kind: "channel",
    channel,
    label: channel === "last" ? "The last conversation" : (labels[channel] ?? channelName(channel)),
    ...(to ? { to } : {}),
    ...(accountId ? { accountId } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

/** Why the gateway says a result won't arrive, if it does. */
function deliveryProblem(preview?: Preview): string | undefined {
  const detail = preview?.detail;
  const failed =
    /will be blocked|requires review|unavailable|unresolved|Unknown target|Configure a channel and delivery target/;
  if (!detail || !failed.test(detail)) return undefined;
  if (/multiple channels are configured/.test(detail))
    return "OpenClaw has more than one channel, so it can't tell where to send these: choose one.";
  // The gateway's own advice ("Configure a channel… or use delivery:{mode:"none"}") is for its CLI.
  const reason = detail
    .replace(/^.*?will be blocked:\s*/, "")
    .split(/\s*Configure a channel and delivery target/)[0]
    .trim();
  const first = /^[^.]*\.?/.exec(reason)?.[0] ?? reason;
  return first.endsWith(".") ? first : `${first}.`;
}

/** A route as people say it: "Slack channel:C0123", "a webhook (hooks.example.com)". */
function routeText(route: Record<string, unknown>, labels: ChannelLabels): string {
  const to = str(route.to);
  if (route.mode === "webhook") {
    const host = to && URL.canParse(to) ? new URL(to).host : to;
    return host ? `a webhook (${host})` : "a webhook";
  }
  const channel = str(route.channel) ?? "last";
  if (channel === "otter") return "Otter";
  const name =
    channel === "last" ? "the last conversation" : (labels[channel] ?? channelName(channel));
  return to ? `${name} ${to}` : name;
}

/** Where failures are reported, when that's set apart from where results go. */
function failureAlertsOf(job: Job, labels: ChannelLabels): string | undefined {
  const alert = job.failureAlert;
  if (alert === false) return "Off";
  const route =
    alert && (alert.channel || alert.to)
      ? alert
      : job.delivery?.failureDestination && typeof job.delivery.failureDestination === "object"
        ? (job.delivery.failureDestination as Record<string, unknown>)
        : undefined;
  if (!route) return undefined;
  const after = alert && typeof alert.after === "number" ? alert.after : undefined;
  return `${routeText(route, labels)}${after ? `, after ${after} failed runs in a row` : ""}`;
}

/** The model an agent turn runs on when it has one of its own. */
function modelOf(job: Job): string | undefined {
  const model = job.payload.kind === "agentTurn" ? job.payload.model : undefined;
  return typeof model === "string" && model ? model : undefined;
}

/** What a job runs when it isn't a message to its agent. */
function runsOf(job: Job): string | undefined {
  const payload = job.payload;
  if (payload.kind === "command" && Array.isArray(payload.argv))
    return `Runs ${payload.argv.map(String).join(" ")}`;
  if (payload.kind === "script") return "Runs a script";
  return undefined;
}

function autoPaused(job: Job): string | undefined {
  const auto = job.state?.autoDisabled;
  if (!auto || job.enabled) return undefined;
  return auto.reason === "consecutive-failures"
    ? `Paused by OpenClaw after ${auto.consecutiveErrors} failed runs in a row`
    : "Paused by OpenClaw: its schedule kept failing";
}

/** The Otter chats a job belongs to: the session it was made in, and the chat it posts to. */
function chatsOf(job: Job): string[] {
  const target = job.delivery?.channel === "otter" ? otterTarget(job.delivery.to) : undefined;
  const posts = typeof target === "object" ? target.chat : undefined;
  return [...new Set([job.sessionKey, posts].filter((key): key is string => !!key))];
}

const definedOnly = <T extends object>(fields: T): T =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;

function lastRunOf(job: Job): ScheduledTask["lastRun"] {
  const state = job.state ?? {};
  const status = state.lastRunStatus ?? state.lastStatus;
  if (!state.lastRunAtMs || !status) return undefined;
  return definedOnly({
    at: state.lastRunAtMs,
    status,
    error: status === "error" ? (state.lastDiagnosticSummary ?? state.lastError) : undefined,
    durationMs: state.lastDurationMs,
  });
}

const nextRunOf = ({ enabled, state, nextRunAtMs }: Job): number | undefined =>
  enabled ? (state?.nextRunAtMs ?? nextRunAtMs) || undefined : undefined;

const descriptionOf = ({ description }: Job): string | undefined =>
  description?.replace(/^\[managed-by=[^\]]*\]\s*/, "").trim() || undefined;

const reportsToChat = ({ sessionTarget, payload }: Job): boolean =>
  sessionTarget !== "main" && payload.kind === "agentTurn";

export function taskOf(
  job: Job,
  defaultAgent: string,
  preview?: Preview,
  labels: ChannelLabels = {},
): ScheduledTask {
  const delivery = deliveryOf(job, labels, preview);
  const chats = chatsOf(job);
  return definedOnly<ScheduledTask>({
    provider: "openclaw",
    id: job.id,
    agent: job.agentId ?? job.sessionKey?.split(":")[1] ?? defaultAgent,
    name: job.displayName || job.name,
    description: descriptionOf(job),
    prompt: promptOf(job),
    runs: runsOf(job),
    schedule: scheduleOf(job.schedule),
    conditional: job.trigger ? true : undefined,
    enabled: job.enabled,
    running: typeof job.state?.runningAtMs === "number",
    nextRunAt: nextRunOf(job),
    lastRun: lastRunOf(job),
    delivery,
    deliveryProblem: delivery.kind === "elsewhere" ? NO_OTTER_CHAT : deliveryProblem(preview),
    failureAlerts: failureAlertsOf(job, labels),
    managedBy: managedBy(job),
    autoPaused: autoPaused(job),
    revision: job.configRevision || undefined,
    chats: chats.length > 0 ? chats : undefined,
    model: modelOf(job),
    undeliverable: reportsToChat(job) ? undefined : true,
  });
}

const CHANGED = "It changed on the gateway while you were editing it. Look again and save.";

/** A gateway's refusal, said for people. */
export function cronError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const code = gatewayCode(error);
  if (/missing scope|operator\.admin/i.test(message)) return new Error(READ_ONLY);
  if (code === "CRON_JOB_NOT_FOUND" || message.startsWith("Automation not found"))
    return new Error("That task is gone from the gateway.");
  if (code === "CRON_JOB_CHANGED") return new Error(CHANGED);
  // The connection was dropped under the request (it went quiet, or the device slept).
  if (message === "gateway client stopped") return new Error(CONNECT_PROBLEMS.unreachable);
  if (/not a known channel: otter/.test(message))
    return new Error(
      "The gateway can't send to Otter yet: set up Messages from your agents in Settings → Agents.",
    );
  return new Error(message.replace(/^invalid cron\.\w+ params: /, ""));
}

const call = (g: CronGateway, method: string, params: unknown) =>
  g.request(method, params).pipe(Effect.mapError(cronError));

const PAGE = 200;

export const listTasks = Effect.fnUntraced(function* (
  g: CronGateway,
  defaultAgent: string,
): Effect.fn.Return<Omit<AgentScheduledTasks, "provider">, Error> {
  const jobs: Job[] = [];
  const previews: Record<string, Preview> = {};
  for (let offset = 0; ;) {
    const page = yield* call(g, "cron.list", {
      includeDisabled: true,
      sortBy: "nextRunAtMs",
      sortDir: "asc",
      limit: PAGE,
      offset,
      includeDeliveryPreviews: true,
    }).pipe(
      read(
        z.object({
          jobs: readableRows(jobSchema),
          hasMore: optionalBoolean,
          nextOffset: z.union([z.number(), z.null()]).optional().catch(undefined),
          deliveryPreviews: z.record(z.string(), previewSchema).optional().catch(undefined),
        }),
      ),
    );
    jobs.push(...page.jobs);
    Object.assign(previews, page.deliveryPreviews);
    if (!page.hasMore || typeof page.nextOffset !== "number" || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  }
  const admin = g.scopes.includes(ADMIN);
  const { channels, labels } = yield* deliveryChannels(g);
  return {
    tasks: jobs.map((job) => taskOf(job, defaultAgent, previews[job.id], labels)),
    ...(admin ? {} : { readOnly: READ_ONLY }),
    channels,
    can: {
      create: admin,
      deliverToOtter: g.otterChannel,
      webhooks: true,
      history: true,
      timeZones: true,
    },
  };
});

const channelsStatusSchema = z.object({
  channelOrder: z.array(z.string()).optional().catch(undefined),
  channelLabels: z.record(z.string(), z.string()).optional().catch(undefined),
  channelMeta: readableRows(z.object({ id: z.string(), label: z.string() }))
    .optional()
    .catch(undefined),
  channelAccounts: z
    .record(
      z.string(),
      readableRows(
        z.object({
          accountId: z.string(),
          enabled: optionalBoolean,
          configured: optionalBoolean,
        }),
      ),
    )
    .optional()
    .catch(undefined),
  channelDefaultAccountId: z.record(z.string(), z.string()).optional().catch(undefined),
});
type ChannelsStatus = z.infer<typeof channelsStatusSchema>;

/** The chat apps the gateway has set up (not Otter, offered on its own), from its snapshot: no probe. */
export const deliveryChannels = Effect.fnUntraced(function* (
  g: CronGateway,
): Effect.fn.Return<{ channels: DeliveryChannel[]; labels: ChannelLabels }, Error> {
  const status = yield* g
    .request("channels.status", {})
    .pipe(read(channelsStatusSchema))
    .pipe(Effect.catch(() => Effect.succeed<ChannelsStatus>({})));
  const labels: ChannelLabels = { ...status.channelLabels };
  for (const meta of status.channelMeta ?? []) labels[meta.id] = meta.label;
  const ids = status.channelMeta?.map((meta) => meta.id) ?? status.channelOrder ?? [];
  const channels = ids.flatMap((id): DeliveryChannel[] => {
    if (id === "otter") return [];
    const accounts = (status.channelAccounts?.[id] ?? [])
      .filter((a) => a.enabled !== false && a.configured !== false)
      .map((a) => a.accountId);
    if (accounts.length === 0) return [];
    const defaultAccount = status.channelDefaultAccountId?.[id];
    return [
      {
        id,
        label: labels[id] ?? channelName(id),
        accounts,
        ...(defaultAccount ? { defaultAccount } : {}),
      },
    ];
  });
  return { channels, labels };
});

/** Who results could go to on a channel: its directory and the conversations the agent has had there. */
export const channelTargets = Effect.fnUntraced(function* (
  g: CronGateway,
  agentId: string,
  channel: string,
): Effect.fn.Return<ChannelTarget[], Error> {
  const result = yield* g
    .request("conversations.list", { agentId, channel, limit: 100 })
    .pipe(
      read(
        z.object({
          conversations: readableRows(
            z.object({
              target: optionalString,
              label: optionalString,
              accountId: optionalString,
            }),
          )
            .optional()
            .catch(undefined),
        }),
      ),
    )
    .pipe(Effect.catch(() => Effect.succeed({ conversations: [] })));
  const seen = new Set<string>();
  return (result.conversations ?? []).flatMap((row) => {
    if (!row.target || seen.has(`${row.accountId}|${row.target}`)) return [];
    seen.add(`${row.accountId}|${row.target}`);
    return [
      {
        target: row.target,
        ...(row.label ? { label: row.label } : {}),
        ...(row.accountId ? { accountId: row.accountId } : {}),
      },
    ];
  });
});

function cronSchedule(schedule: ScheduledTaskInput["schedule"]): Record<string, unknown> {
  if (schedule.kind === "cron")
    return { kind: "cron", expr: schedule.expr, ...(schedule.tz ? { tz: schedule.tz } : {}) };
  if (schedule.kind === "every") return { kind: "every", everyMs: schedule.everyMs };
  return { kind: "at", at: schedule.at };
}

const sameSchedule = (job: Job["schedule"], wanted: Record<string, unknown>) =>
  Object.keys(wanted).every((key) => job[key] === wanted[key]) &&
  (wanted.kind !== "cron" || (job.tz ?? undefined) === wanted.tz);

/** A job's delivery for where results should go. */
function deliveryFor(to: ResultsTo): Record<string, unknown> {
  if (to.kind === "new-chat") return { mode: "announce", channel: "otter", to: NEW_CHAT };
  if (to.kind === "channel")
    return {
      mode: "announce",
      channel: to.channel,
      to: to.to,
      ...(to.accountId ? { accountId: to.accountId } : {}),
    };
  if (to.kind === "webhook") return { mode: "webhook", to: to.url };
  return { mode: "none" };
}

/**
 * The patch that sends results there, or null when they already go there. The gateway merges a
 * delivery patch, so what pointed at the old target (its account, topic) is cleared; where
 * failures are reported is a setting of its own and stays.
 */
export function deliveryPatch(
  current: Job["delivery"],
  to: ResultsTo,
): Record<string, unknown> | null {
  const wanted = deliveryFor(to);
  const now = current ?? { mode: "none" };
  const same =
    now.mode === wanted.mode &&
    (wanted.mode === "none" ||
      ((str(now.channel) ?? null) === (str(wanted.channel) ?? null) &&
        str(now.to) === str(wanted.to) &&
        (wanted.mode !== "announce" ||
          (str(now.accountId) ?? null) === (str(wanted.accountId) ?? null))));
  if (same) return null;
  // A topic belongs to its chat: it goes with a new chat, not with a new account.
  const sameChat =
    now.mode === wanted.mode &&
    str(now.channel) === str(wanted.channel) &&
    str(now.to) === str(wanted.to);
  return {
    channel: null,
    to: null,
    accountId: null,
    ...(sameChat ? {} : { threadId: null }),
    ...(wanted.mode === "announce" ? {} : { completionDestination: null }),
    ...wanted,
  };
}

const addTask = Effect.fnUntraced(function* (
  g: CronGateway,
  input: ScheduledTaskInput,
): Effect.fn.Return<string, Error> {
  if (input.prompt === undefined)
    return yield* Effect.fail(new Error("Say what the agent should do."));
  const added = yield* call(g, "cron.add", {
    name: input.name,
    ...(input.agent ? { agentId: input.agent } : {}),
    sessionTarget: "isolated",
    wakeMode: "now",
    schedule: cronSchedule(input.schedule),
    ...(input.schedule.kind === "at" ? { deleteAfterRun: true } : {}),
    payload: {
      kind: "agentTurn",
      message: input.prompt,
      ...(input.model ? { model: input.model } : {}),
    },
    delivery: deliveryFor(input.resultsTo ?? { kind: "off" }),
  }).pipe(
    read(
      z.object({
        id: optionalString,
        job: z.object({ id: optionalString }).optional().catch(undefined),
      }),
    ),
  );
  return added.id ?? added.job?.id ?? "";
});

function namePatch(job: Job, name: string): Record<string, unknown> {
  if (name === (job.displayName || job.name)) return {};
  return { name, ...(job.displayName ? { displayName: null } : {}) };
}

function schedulePatch(job: Job, wanted: Record<string, unknown>): Record<string, unknown> {
  const current = job.schedule;
  if (sameSchedule(current, wanted)) return {};
  const keepsStagger =
    wanted.kind === "cron" && current.kind === "cron" && typeof current.staggerMs === "number";
  const isOneOff = wanted.kind === "at";
  const wasOneOff = current.kind === "at";
  return {
    schedule: keepsStagger ? { ...wanted, staggerMs: current.staggerMs } : wanted,
    ...(isOneOff === wasOneOff ? {} : { deleteAfterRun: isOneOff }),
  };
}

function promptChange(job: Job, prompt: string | undefined): Record<string, unknown> {
  const current = promptOf(job);
  if (prompt === undefined || current === undefined || prompt === current) return {};
  return { [job.payload.kind === "agentTurn" ? "message" : "text"]: prompt };
}

function modelChange(job: Job, model: ScheduledTaskInput["model"]): Record<string, unknown> {
  if (job.payload.kind !== "agentTurn" || model === undefined) return {};
  return (model ?? undefined) === modelOf(job) ? {} : { model };
}

function payloadPatch(job: Job, { prompt, model }: ScheduledTaskInput): Record<string, unknown> {
  const change = { ...promptChange(job, prompt), ...modelChange(job, model) };
  return Object.keys(change).length > 0 ? { payload: { ...job.payload, ...change } } : {};
}

function agentPatch(job: Job, agent: string | undefined): Record<string, unknown> {
  return agent && agent !== job.agentId && !job.sessionKey ? { agentId: agent } : {};
}

function resultsPatch(job: Job, resultsTo: ResultsTo | undefined): Record<string, unknown> {
  const delivery = resultsTo && deliveryPatch(job.delivery, resultsTo);
  return delivery ? { delivery } : {};
}

const updateTask = Effect.fnUntraced(function* (
  g: CronGateway,
  id: string,
  input: ScheduledTaskInput,
): Effect.fn.Return<void, Error> {
  const job = yield* call(g, "cron.get", { id }).pipe(read(jobSchema));
  if (job.declarationKey)
    return yield* Effect.fail(
      new Error("OpenClaw keeps this one itself: it can be paused or run, not changed."),
    );
  if (input.revision && job.configRevision && input.revision !== job.configRevision)
    return yield* Effect.fail(new Error(CHANGED));
  const patch = {
    ...namePatch(job, input.name),
    ...schedulePatch(job, cronSchedule(input.schedule)),
    ...payloadPatch(job, input),
    ...agentPatch(job, input.agent),
    ...resultsPatch(job, input.resultsTo),
  };
  if (Object.keys(patch).length === 0) return;
  const revision = input.revision ?? job.configRevision;
  yield* call(g, "cron.update", {
    id,
    patch,
    ...(revision ? { expectedConfigRevision: revision } : {}),
  });
});

export const saveTask = Effect.fnUntraced(function* (
  g: CronGateway,
  id: string | null,
  input: ScheduledTaskInput,
): Effect.fn.Return<string, Error> {
  if (!id) return yield* addTask(g, input);
  yield* updateTask(g, id, input);
  return id;
});

export const setTaskEnabled = Effect.fnUntraced(function* (
  g: CronGateway,
  id: string,
  enabled: boolean,
) {
  yield* call(g, "cron.update", { id, patch: { enabled } });
});

export const runTask = Effect.fnUntraced(function* (g: CronGateway, id: string) {
  yield* call(g, "cron.run", { id, mode: "force" });
});

export const removeTask = Effect.fnUntraced(function* (g: CronGateway, id: string) {
  const job = yield* call(g, "cron.get", { id }).pipe(read(jobSchema));
  if (job.declarationKey)
    return yield* Effect.fail(
      new Error("OpenClaw keeps this one itself: pause it instead of deleting it."),
    );
  yield* call(g, "cron.remove", { id });
});

/** A task whose prompt can change: an agent's or a system event's, not one OpenClaw keeps itself. */
export type PromptedTask = {
  id: string;
  name: string;
  payload: Job["payload"];
  revision?: string;
};

/** A task by its id, or by its name for an agent that knows it by that. */
const findJob = Effect.fnUntraced(function* (
  g: CronGateway,
  task: string,
): Effect.fn.Return<Job, Error> {
  const wanted = task.toLowerCase();
  const jobs: Job[] = [];
  for (let offset = 0; ;) {
    const page = yield* call(g, "cron.list", { includeDisabled: true, limit: PAGE, offset }).pipe(
      read(
        z.object({
          jobs: readableRows(jobSchema),
          hasMore: optionalBoolean,
          nextOffset: z.union([z.number(), z.null()]).optional().catch(undefined),
        }),
      ),
    );
    jobs.push(...page.jobs);
    if (!page.hasMore || typeof page.nextOffset !== "number" || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  }
  const named = (job: Job) => `${job.displayName || job.name} (${job.id})`;
  const byId = jobs.find((job) => job.id === task);
  if (byId) return byId;
  const byName = jobs.filter((job) => (job.displayName || job.name).toLowerCase() === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1)
    return yield* Effect.fail(
      new Error(
        `More than one scheduled task is called "${task}": ${byName.map(named).join(", ")}. Say which by its id.`,
      ),
    );
  return yield* Effect.fail(
    new Error(`No scheduled task "${task}". There are: ${jobs.map(named).join(", ") || "none"}.`),
  );
});

export const promptedTask = Effect.fnUntraced(function* (
  g: CronGateway,
  task: string,
): Effect.fn.Return<PromptedTask, Error> {
  const job = yield* findJob(g, task);
  if (job.declarationKey)
    return yield* Effect.fail(
      new Error("OpenClaw keeps this one itself: it can be paused or run, not changed."),
    );
  if (promptOf(job) === undefined)
    return yield* Effect.fail(new Error("This scheduled task has no prompt to change."));
  return {
    id: job.id,
    name: job.displayName || job.name,
    payload: job.payload,
    ...(job.configRevision ? { revision: job.configRevision } : {}),
  };
});

/** Replaces what the task asks, unless it changed since it was read. */
export const setTaskPrompt = Effect.fnUntraced(function* (
  g: CronGateway,
  task: PromptedTask,
  prompt: string,
) {
  // Without a revision to name, the gateway can't refuse a stale write: look again first.
  if (!task.revision) {
    const now = yield* call(g, "cron.get", { id: task.id }).pipe(read(jobSchema));
    if (JSON.stringify(now.payload) !== JSON.stringify(task.payload))
      return yield* Effect.fail(new Error(CHANGED));
  }
  const key = task.payload.kind === "agentTurn" ? "message" : "text";
  yield* call(g, "cron.update", {
    id: task.id,
    patch: { payload: { ...task.payload, [key]: prompt } },
    ...(task.revision ? { expectedConfigRevision: task.revision } : {}),
  });
});

const HISTORY_PAGES = 5;

/** A run's id for Otter: the gateway's run id, or when it ran for runs logged without one. */
const runKey = (entry: RunEntry) => entry.runId ?? `at:${entry.runAtMs ?? entry.ts}`;

export const taskRuns = Effect.fnUntraced(function* (
  g: CronGateway,
  id: string,
  limit: number,
): Effect.fn.Return<TaskRun[], Error> {
  const { entries } = yield* call(g, "cron.runs", {
    id,
    limit,
    sortDir: "desc",
  }).pipe(read(z.object({ entries: readableRows(runEntrySchema) })));
  return entries.map((entry) => ({
    id: runKey(entry),
    at: entry.runAtMs ?? entry.ts,
    status: entry.status ?? "ok",
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.status === "error"
      ? { error: entry.diagnostics?.summary ?? entry.error ?? "It failed." }
      : {}),
    ...(entry.summary ? { summary: entry.summary } : {}),
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.delivery?.resolved?.channel
      ? {
          sentTo: {
            channel: entry.delivery.resolved.channel,
            ...(entry.delivery.resolved.to ? { to: entry.delivery.resolved.to } : {}),
          },
        }
      : {}),
    ...(entry.delivery?.resolved?.ok === false && entry.delivery.resolved.error
      ? { deliveryError: entry.delivery.resolved.error }
      : {}),
    // "silent": the agent chose to send nothing, not a failure.
    ...(entry.deliverySuppressionReason === "silent"
      ? { silent: true as const }
      : entry.deliveryStatus === "delivered" || entry.deliveryStatus === "not-delivered"
        ? { delivered: entry.deliveryStatus === "delivered" }
        : typeof entry.delivery?.resolved?.ok === "boolean"
          ? { delivered: entry.delivery.resolved.ok }
          : {}),
  }));
});

/** What the agent `agentId`'s tasks can run on: the models the gateway offers it, and its own. */
export const taskModels = Effect.fnUntraced(function* (
  g: CronGateway,
  agentId: string,
): Effect.fn.Return<TaskModels, Error> {
  const [models, { agents }] = yield* Effect.all(
    [
      gatewayModels(g.request, agentId),
      g.request("agents.list", {}).pipe(
        read(
          z.object({
            agents: readableRows(
              z.object({
                id: z.string(),
                model: z.object({ primary: optionalString }).optional().catch(undefined),
              }),
            )
              .optional()
              .catch(undefined),
          }),
        ),
      ),
    ],
    { concurrency: "unbounded" },
  );
  const agentModel = agents?.find((agent) => agent.id === agentId)?.model?.primary;
  return { ...(agentModel ? { agentModel } : {}), models };
});

const transcriptGone = (error: unknown) =>
  error instanceof Error && error.message.startsWith("The recorded cron transcript is unavailable");

/**
 * The rows of one run (`cron.history`). The scheduler writes the job's message, with its own
 * preamble for unattended runs, as the run's first row: that's shown as what was asked.
 */
export const runRows = Effect.fnUntraced(function* (
  g: CronGateway,
  id: string,
  runId: string,
): Effect.fn.Return<Record<string, unknown>[], Error> {
  const at = /^at:(\d+)$/.exec(runId)?.[1];
  const messages: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const params = {
      id,
      ...(at ? { runAtMs: Number(at) } : { runId }),
      limit: 200,
      ...(cursor ? { cursor } : {}),
    };
    const answer = yield* Effect.result(
      g
        .request("cron.history", params)
        .pipe(read(z.object({ messages: rowList, nextCursor: optionalString }))),
    );
    if (answer._tag === "Failure") {
      if (page === 0 && transcriptGone(answer.failure)) return [];
      return yield* Effect.fail(cronError(answer.failure));
    }
    const result = answer.success;
    messages.push(...result.messages);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return messages.map((row) => {
    const { provenance: raw, ...rest } = row;
    const provenance = raw as { kind?: string; sourceTool?: string } | undefined;
    if (provenance?.kind !== "internal_system" || provenance.sourceTool !== "cron") return row;
    // Without its provenance: the task's prompt is shown as the run's message.
    const text = typeof row.content === "string" ? row.content : "";
    return { ...rest, role: "user", content: text.split(/\nCurrent time: /)[0] };
  });
});
