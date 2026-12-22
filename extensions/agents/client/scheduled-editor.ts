import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentScheduledTasks,
  ChannelTarget,
  DeliveryChannel,
  ResultsTo,
  ScheduledTask,
  ScheduledTaskInput,
  TaskModels,
} from "@otter/contracts/scheduled";
import { readableError } from "@otter/client/errors";
import { host } from "@otter/client/host";
import {
  scheduledTasksKey,
  deliveryText,
  destinationOf,
  keyOf,
  modelName,
  ownerKey,
  resultsToOf,
  useTaskModels,
  type Destination,
} from "./agent-scheduled.ts";
import { canStartChat, enabledModels } from "./agent-providers.ts";
import { agentApi, type ProviderKind, type ProviderSnapshot } from "./api.ts";
import { get, useChats } from "./chat-state.ts";
import {
  localTimeZone,
  newWhenForm,
  scheduleOfForm,
  scheduleText,
  whenFormOf,
  whenProblem,
  type Repeat,
  type WhenForm,
} from "./scheduled-text.ts";

export type Option = { value: string; label: string };

export const REPEATS: { value: Repeat; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "interval", label: "Every few minutes or hours" },
  { value: "once", label: "Once" },
  { value: "cron", label: "Custom (cron)" },
];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const WEEKDAY_OPTIONS: Option[] = WEEKDAYS.map((d, i) => ({
  value: String(i),
  label: `on ${d}`,
}));

export const MONTH_DAY_OPTIONS: Option[] = Array.from({ length: 31 }, (_, i) => ({
  value: String(i + 1),
  label: i < 28 ? `on day ${i + 1}` : `on day ${i + 1} (skips shorter months)`,
}));

export const UNIT_OPTIONS: Option[] = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
];

/** Repeats at a time of day. */
export const TIMED = new Set<Repeat>(["daily", "weekdays", "weekly", "monthly"]);

/** How a channel names who gets a message, as a hint for the recipient field. */
const TARGET_HINTS: Record<string, string> = {
  slack: "channel:C0123ABC or user:U0123ABC",
  discord: "channel:<id> or user:<id>",
  telegram: "@username or chat id",
  whatsapp: "+15551234567",
  signal: "+15551234567 or group:<id>",
  imessage: "chat_id:123 or +15551234567",
  matrix: "room:!id:server or user:@you:server",
  msteams: "user:<id> or conversation:<id>",
};

export const targetHint = (channel: string) =>
  TARGET_HINTS[channel] ?? "A chat, user or phone number";

/** The select's value for a schedule with no zone of its own: the agent's. */
const AGENT_ZONE = "agent";
/** The select's value for a task with no model of its own: the agent's. */
const AGENT_MODEL = "agent";

/** Who can run a new task: each agent that makes them, or each of a gateway's agents that's on (`subAgents`). */
export type Owner = { provider: string; agent?: string; label: string };

export function taskOwners(
  agents: AgentScheduledTasks[],
  providers: ProviderSnapshot[],
  subAgents: (kind: ProviderKind) => boolean,
): Owner[] {
  return agents
    .filter((a) => a.can.create && !a.readOnly)
    .flatMap((a) => {
      const snapshot = providers.find((p) => p.id === a.provider);
      const name = snapshot?.name ?? a.provider;
      if (!snapshot || !subAgents(snapshot.kind)) return [{ provider: a.provider, label: name }];
      if (!canStartChat(snapshot)) return [];
      if (!snapshot.models.length) return [{ provider: a.provider, label: name }];
      return enabledModels(snapshot).map((m) => ({
        provider: a.provider,
        agent: m.slug,
        label: snapshot.models.length > 1 ? `${m.name} · ${name}` : m.name,
      }));
    });
}

/** The channel results go to on, when they go to one. */
export const destinationChannel = (agent: AgentScheduledTasks, dest: Destination) =>
  dest.pick.startsWith("channel:")
    ? agent.channels.find((c) => `channel:${c.id}` === dest.pick)
    : undefined;

/** Where results can go: where they go now (when the editor can't say it), Otter, a channel, a webhook, nowhere. */
export function resultsOptions(task: ScheduledTask | null, agent: AgentScheduledTasks): Option[] {
  const chats = !task?.undeliverable;
  const d = task?.delivery;
  const keep = !d ? null : d.kind === "otter" && d.chat === "one" ? "This chat" : deliveryText(d);
  return [
    ...(keep && destinationOf(task, agent).pick === "keep" ? [{ value: "keep", label: keep }] : []),
    ...(chats && agent.can.deliverToOtter
      ? [{ value: "new-chat", label: "A new chat in Otter each time" }]
      : []),
    ...(chats ? agent.channels.map((c) => ({ value: `channel:${c.id}`, label: c.label })) : []),
    ...(agent.can.webhooks ? [{ value: "webhook", label: "A webhook" }] : []),
    { value: "off", label: "Off" },
  ];
}

export function resultsDescription(
  dest: Destination,
  channel: DeliveryChannel | undefined,
): string {
  if (dest.pick === "off") return "Results stay on the agent.";
  if (dest.pick === "webhook") return "Each finished run is posted there.";
  if (dest.pick === "new-chat")
    return "Each run's result arrives as a new chat in Otter, and notifies you.";
  if (channel) return `The agent posts each result on ${channel.label}.`;
  return "Results keep going where they go now.";
}

/**
 * Where results go once you pick `pick`: the task's own recipient and account when it's the
 * channel it posts to now, else none, from the channel's default account when it has several.
 */
export function pickDestination(
  dest: Destination,
  pick: string,
  task: ScheduledTask | null,
  agent: AgentScheduledTasks,
): Destination {
  const d = task?.delivery;
  const next = agent.channels.find((c) => `channel:${c.id}` === pick);
  const same = d?.kind === "channel" && `channel:${d.channel}` === pick;
  return {
    ...dest,
    pick,
    to: same ? (d.to ?? "") : "",
    account:
      same && d.accountId
        ? d.accountId
        : next && next.accounts.length > 1
          ? (next.defaultAccount ?? next.accounts[0])
          : "",
  };
}

/** The account results are posted as on a channel. */
export const destinationAccount = (dest: Destination, channel: DeliveryChannel | undefined) =>
  dest.account || channel?.defaultAccount || channel?.accounts[0];

/** Who on a channel the agent can name, for the recipient field: those reached as the account. */
export function useDeliveryTargets(
  agent: AgentScheduledTasks,
  agentId: string,
  channel: DeliveryChannel | undefined,
  account: string | undefined,
): ChannelTarget[] {
  const owner = useChats((s) => s.owner);
  const targets = useQuery({
    queryKey: ["agent-scheduled-targets", owner?.id, agent.provider, agentId, channel?.id],
    queryFn: () => agentApi.scheduledTargets(agent.provider, agentId, channel!.id),
    enabled: Boolean(owner && channel),
    staleTime: 60_000,
  });
  return (targets.data ?? []).filter((t) => !account || !t.accountId || t.accountId === account);
}

/** The models a task can run on, the agent's own first; a model no longer offered stays listed. */
export function modelOptions(models: TaskModels | undefined, model: string): Option[] {
  return [
    {
      value: AGENT_MODEL,
      label: models?.agentModel
        ? `The agent's (${modelName(models, models.agentModel)})`
        : "The agent's",
    },
    ...(model && !models?.models.some((m) => m.id === model)
      ? [{ value: model, label: model }]
      : []),
    ...(models?.models ?? []).map((m) => ({ value: m.id, label: m.name })),
  ];
}

/** The time zones a schedule can be in, the agent's first; a zone this device doesn't know stays listed. */
export function zoneOptions(tz: string, zones: string[]): Option[] {
  return [
    { value: AGENT_ZONE, label: "The agent's time zone" },
    ...(zones.includes(tz) || !tz ? zones : [tz, ...zones]).map((z) => ({
      value: z,
      label: z.replaceAll("_", " "),
    })),
  ];
}

type TaskFields = {
  owner: string;
  name: string;
  prompt: string;
  model: string;
  when: WhenForm;
  whenChanged: boolean;
  destination: Destination;
};

function ownerOf(key: string) {
  const [provider, agent = ""] = key.split("|");
  return { provider, agent };
}

function initialFields(
  task: ScheduledTask | null,
  agents: AgentScheduledTasks[],
  owners: Owner[],
): TaskFields {
  const runner = task ?? owners[0];
  return {
    owner: runner ? ownerKey(runner) : "",
    name: task?.name ?? "",
    prompt: task?.prompt ?? "",
    model: task?.model ?? "",
    when: (task && whenFormOf(task.schedule)) || newWhenForm(),
    whenChanged: false,
    destination: destinationOf(
      task,
      agents.find((a) => a.provider === (runner?.provider ?? "")),
    ),
  };
}

type EditedSchedule = { kept: ScheduledTaskInput["schedule"] | null; form: WhenForm };

function editedSchedule(
  task: ScheduledTask | null,
  { when, whenChanged }: TaskFields,
  zoned: boolean,
): EditedSchedule {
  const saved = whenChanged ? undefined : task?.schedule;
  return {
    kept: saved && saved.kind !== "other" ? saved : null,
    form: zoned ? when : { ...when, tz: "" },
  };
}

const scheduleProblem = ({ kept, form }: EditedSchedule) => (kept ? null : whenProblem(form));

const scheduleToSave = ({ kept, form }: EditedSchedule) => kept ?? scheduleOfForm(form);

const runsAgentTurn = (task: ScheduledTask | null) => !task || task.prompt !== undefined;

function editorOptions(
  task: ScheduledTask | null,
  agent: AgentScheduledTasks | undefined,
  kind: ProviderKind | undefined,
  { repeat }: WhenForm,
) {
  const can = agent?.can;
  return {
    ownModel: runsAgentTurn(task) && !task?.undeliverable,
    routes: Boolean(can?.deliverToOtter || can?.webhooks || agent?.channels.length),
    zoned: Boolean(can?.timeZones) && (TIMED.has(repeat) || repeat === "cron"),
    needsDeliveries: kind === "openclaw" && !can?.deliverToOtter && !task?.undeliverable,
  };
}

function taskInput(
  task: ScheduledTask | null,
  { name, prompt, model, owner }: TaskFields,
  schedule: EditedSchedule,
  resultsTo: ResultsTo | undefined,
): ScheduledTaskInput {
  const newTaskAgent = task ? "" : ownerOf(owner).agent;
  const modelChanged = model !== (task?.model ?? "");
  return {
    name: name.trim(),
    ...(runsAgentTurn(task) && { prompt: prompt.trim() }),
    schedule: scheduleToSave(schedule),
    ...(newTaskAgent && { agent: newTaskAgent }),
    ...(resultsTo && { resultsTo }),
    ...(modelChanged && { model: model || null }),
    ...(task?.revision && { revision: task.revision }),
  };
}

export function useTaskEditor({
  task,
  agents,
  providers,
  subAgents,
  onCreated,
}: {
  task: ScheduledTask | null;
  agents: AgentScheduledTasks[];
  providers: ProviderSnapshot[];
  subAgents: (kind: ProviderKind) => boolean;
  onCreated: (key: string) => void;
}) {
  const choices = taskOwners(agents, providers, subAgents);
  const [fields, setFields] = useState(() => initialFields(task, agents, choices));
  const { owner, name, prompt, model, when, destination } = fields;
  const { provider, agent: agentId = "" } = task ?? ownerOf(owner);
  const agentTasks = agents.find((a) => a.provider === provider);
  const ownerSnapshot = providers.find((p) => p.id === provider);
  const qc = useQueryClient();
  const account = useChats((s) => s.owner);
  const isCurrent = () => !!account && get().owner === account;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (patch: Partial<TaskFields>) => setFields((f) => ({ ...f, ...patch }));
  const correct = (patch: Partial<TaskFields>) => {
    setError(null);
    change(patch);
  };
  const setWhen = (patch: Partial<WhenForm>) => {
    setError(null);
    setFields((f) => ({ ...f, whenChanged: true, when: { ...f.when, ...patch } }));
  };

  const asksPrompt = runsAgentTurn(task);
  const { ownModel, routes, zoned, needsDeliveries } = editorOptions(
    task,
    agentTasks,
    ownerSnapshot?.kind,
    when,
  );
  const models = useTaskModels(provider, agentId, ownModel).data;
  const schedule = editedSchedule(task, fields, zoned);

  const refuse = (problem: string) => {
    setError(problem);
    throw new Error(problem);
  };

  const send = async (input: ScheduledTaskInput) => {
    const saved = await agentApi.saveScheduledTask(provider, task?.id ?? null, input);
    if (!isCurrent()) return;
    await qc.invalidateQueries({ queryKey: scheduledTasksKey(account) });
    if (!isCurrent()) return;
    host().notice({ tone: "success", title: task ? "Saved" : `${input.name} is scheduled` });
    if (!task && saved.id) onCreated(keyOf({ provider, id: saved.id }));
  };

  const save = async () => {
    if (!isCurrent()) throw new Error("The Otter account changed.");
    if (!name.trim()) return refuse("Give it a name.");
    if (asksPrompt && !prompt.trim()) return refuse("Say what the agent should do.");
    const problem = scheduleProblem(schedule);
    if (problem) return refuse(problem);
    const results = routes ? resultsToOf(destination) : undefined;
    if (results && "problem" in results) return refuse(results.problem);
    setBusy(true);
    setError(null);
    try {
      await send(taskInput(task, fields, schedule, results));
    } catch (err) {
      if (!isCurrent()) return;
      setError(readableError(err));
      throw err;
    } finally {
      if (isCurrent()) setBusy(false);
    }
  };

  return {
    owners: choices.map((o) => ({ value: ownerKey(o), label: o.label })),
    owner,
    setOwner: (value: string) => {
      const newAgent = agents.find((a) => a.provider === ownerOf(value).provider);
      change({ owner: value, model: "", destination: destinationOf(null, newAgent) });
    },
    ownerKind: ownerSnapshot?.kind,
    ownerName: ownerSnapshot?.name ?? "the agent",
    agentTasks,
    agentId,
    name,
    setName: (value: string) => correct({ name: value }),
    asksPrompt,
    prompt,
    setPrompt: (value: string) => correct({ prompt: value }),
    picksModel: ownModel && Boolean(models?.models.length || task?.model),
    modelValue: model || AGENT_MODEL,
    modelOptions: modelOptions(models, model),
    setModel: (value: string) => change({ model: value === AGENT_MODEL ? "" : value }),
    when,
    setWhen,
    zoned,
    zoneValue: when.tz || AGENT_ZONE,
    zoneOptions: zoneOptions(when.tz, Intl.supportedValuesOf?.("timeZone") ?? [localTimeZone()]),
    setZone: (tz: string) => setWhen({ tz: tz === AGENT_ZONE ? "" : tz }),
    summary: scheduleProblem(schedule) ? null : scheduleText(scheduleToSave(schedule)),
    routes,
    destination,
    setDestination: (next: Destination) => correct({ destination: next }),
    needsDeliveries,
    error,
    busy,
    save,
  };
}
