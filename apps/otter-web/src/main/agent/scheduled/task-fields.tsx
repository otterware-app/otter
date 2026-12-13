import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { type Repeat, type WhenForm } from "@otter/client/agents/scheduled-text";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { type Destination } from "@otter/client/agents/agent-scheduled";
import {
  MONTH_DAY_OPTIONS,
  REPEATS,
  TIMED,
  UNIT_OPTIONS,
  WEEKDAY_OPTIONS,
  destinationAccount,
  destinationChannel,
  pickDestination,
  resultsDescription,
  resultsOptions,
  targetHint,
  useDeliveryTargets,
} from "@otter/client/agents/scheduled-editor";

export function SelectField({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  label: string;
  className?: string;
}) {
  return (
    <Select
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function RepeatFields({
  when,
  onChange,
}: {
  when: WhenForm;
  onChange: (patch: Partial<WhenForm>) => void;
}) {
  return (
    <>
      <SelectField
        label="Repeat"
        value={when.repeat}
        onChange={(value) => onChange({ repeat: value as Repeat })}
        options={REPEATS}
      />
      {when.repeat === "weekly" ? (
        <SelectField
          label="Day"
          value={String(when.weekday)}
          onChange={(value) => onChange({ weekday: Number(value) })}
          options={WEEKDAY_OPTIONS}
        />
      ) : null}
      {when.repeat === "monthly" ? (
        <SelectField
          label="Day of the month"
          value={String(when.monthDay)}
          onChange={(value) => onChange({ monthDay: Number(value) })}
          options={MONTH_DAY_OPTIONS}
        />
      ) : null}
      {TIMED.has(when.repeat) ? (
        <Input
          type="time"
          aria-label="Time"
          value={when.time}
          onChange={(e) => onChange({ time: e.target.value })}
          className="w-32"
        />
      ) : null}
      {when.repeat === "interval" ? (
        <>
          <Input
            type="number"
            aria-label="How often"
            min={1}
            value={when.every}
            onChange={(e) => onChange({ every: Math.round(Number(e.target.value)) })}
            className="w-20"
          />
          <SelectField
            label="Unit"
            value={when.unit}
            onChange={(value) => onChange({ unit: value as WhenForm["unit"] })}
            options={UNIT_OPTIONS}
          />
        </>
      ) : null}
      {when.repeat === "once" ? (
        <Input
          type="datetime-local"
          aria-label="Date and time"
          value={when.once}
          onChange={(e) => onChange({ once: e.target.value })}
          className="w-56"
        />
      ) : null}
      {when.repeat === "cron" ? (
        <Input
          font="mono"
          aria-label="Cron expression"
          value={when.cron}
          placeholder="0 9 * * 1-5"
          onChange={(e) => onChange({ cron: e.target.value })}
          className="w-44"
        />
      ) : null}
    </>
  );
}

export function ResultsField({
  task,
  agent,
  agentId,
  value,
  onChange,
}: {
  task: ScheduledTask | null;
  agent: AgentScheduledTasks;
  agentId: string;
  value: Destination;
  onChange: (dest: Destination) => void;
}) {
  const channel = destinationChannel(agent, value);
  const account = destinationAccount(value, channel);
  const suggestions = useDeliveryTargets(agent, agentId, channel, account);
  const set = (patch: Partial<Destination>) => onChange({ ...value, ...patch });
  const listId = `targets-${agent.provider}-${channel?.id ?? ""}`;
  return (
    <Field label="Send results to" description={resultsDescription(value, channel)}>
      <div className="flex flex-wrap items-center gap-2">
        <SelectField
          label="Send results to"
          value={value.pick}
          onChange={(pick) => onChange(pickDestination(value, pick, task, agent))}
          options={resultsOptions(task, agent)}
        />
        {channel && channel.accounts.length > 1 ? (
          <SelectField
            label="Account"
            value={account ?? ""}
            onChange={(account) => set({ account })}
            options={channel.accounts.map((a) => ({ value: a, label: `as ${a}` }))}
          />
        ) : null}
      </div>
      {channel ? (
        <>
          <Input
            aria-label={`Who on ${channel.label}`}
            value={value.to}
            list={listId}
            placeholder={targetHint(channel.id)}
            onChange={(e) => set({ to: e.target.value })}
            className="font-mono"
          />
          <datalist id={listId}>
            {suggestions.map((t) => (
              <option key={`${t.accountId}|${t.target}`} value={t.target}>
                {t.label}
              </option>
            ))}
          </datalist>
        </>
      ) : null}
      {value.pick === "webhook" ? (
        <Input
          aria-label="Webhook address"
          value={value.url}
          placeholder="https://example.com/hooks/otter"
          onChange={(e) => set({ url: e.target.value })}
          className="font-mono"
        />
      ) : null}
    </Field>
  );
}
