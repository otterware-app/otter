import { useAgentProviders } from "../../client/agent-providers.ts";
import { keyOf, useScheduledTasks } from "../../client/agent-scheduled.ts";
import {
  MONTH_DAY_OPTIONS,
  REPEATS,
  UNIT_OPTIONS,
  WEEKDAY_OPTIONS,
  destinationAccount,
  destinationChannel,
  pickDestination,
  resultsDescription,
  resultsOptions,
  targetHint,
  useDeliveryTargets,
  useTaskEditor,
} from "../../client/scheduled-editor.ts";
import { localDateTime, type Repeat, type WhenForm } from "../../client/scheduled-text.ts";
import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import type { Destination } from "../../client/agent-scheduled.ts";
import { Chip } from "@otter/ui-native/components/chip";
import { SettingsSection } from "@otter/ui-native/components/settings";
import { Sheet } from "@otter/ui-native/components/sheet";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { useRef, useState, type ReactElement } from "react";
import { ActionSheetIOS, ScrollView, View } from "react-native";

import { agentTraits } from "@otter/otter-agents-mobile/extension-kit/agents/registry";
import { cancelPendingOpen } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import { DateCell, FieldCell, PickerCell, SegmentedCell, StepperCell } from "./form.tsx";

/** Makes a scheduled task, or changes one (TaskEditor.swift): who runs it, what it does, when, and where its results go. */
export function TaskEditor() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const query = useScheduledTasks();
  const providers = useAgentProviders().data?.providers;
  const agents = query.data;
  const task = id ? agents?.flatMap((a) => a.tasks).find((t) => keyOf(t) === id) : null;
  const title = id ? "Edit task" : "New scheduled task";
  if (!agents || !providers || task === undefined)
    return (
      <Sheet title={title} onCancel={() => router.back()}>
        {query.isLoading ? (
          <Spinner />
        ) : (
          <Text size="base" color="mutedForeground" style={{ textAlign: "center" }}>
            This task is gone.
          </Text>
        )}
      </Sheet>
    );
  return <Editor title={title} task={task} agents={agents} providers={providers} />;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "HH:MM" as today's date at that time, for the time picker. */
function timeDate(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  const date = new Date();
  date.setHours(hour || 0, minute || 0, 0, 0);
  return date;
}

function askToDiscardChanges(onDiscard: () => void) {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      options: ["Discard changes", "Keep editing"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => (index === 0 ? onDiscard() : cancelPendingOpen()),
  );
}

function Editor({
  title,
  task,
  agents,
  providers,
}: {
  title: string;
  task: ScheduledTask | null;
  agents: AgentScheduledTasks[];
  providers: NonNullable<ReturnType<typeof useAgentProviders>["data"]>["providers"];
}) {
  const [changed, setChanged] = useState(false);
  const created = useRef<string | null>(null);
  const editor = useTaskEditor({
    task,
    agents,
    providers,
    subAgents: (kind) => Boolean(agentTraits(kind)?.subAgents),
    onCreated: (key) => {
      created.current = key;
    },
  });
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      setChanged(true);
      set(value);
    };
  const { when } = editor;
  const setWhen = change((patch: Partial<WhenForm>) => editor.setWhen(patch));
  const allowLeaving = usePreventRemove(changed, ({ repeat }) =>
    askToDiscardChanges(() => {
      setChanged(false);
      repeat();
    }),
  );

  const save = async () => {
    try {
      await editor.save();
    } catch {
      return;
    }
    setChanged(false);
    allowLeaving();
    router.back();
    if (created.current)
      router.push({ pathname: "/scheduled/[id]", params: { id: created.current } });
  };

  return (
    <Sheet
      title={title}
      onCancel={() => router.back()}
      onDone={() => void save()}
      doneLabel={editor.busy ? "Saving…" : task ? "Save" : "Schedule"}
      doneDisabled={editor.busy || !editor.owner}
    >
      <Text size="sm" color="mutedForeground" style={{ paddingHorizontal: 8 }}>
        The agent runs it on its own, on time, whether or not Otter is open.
      </Text>
      {!task && editor.owners.length > 1 ? (
        <SettingsSection>
          <PickerCell
            title="Agent"
            value={editor.owner}
            options={editor.owners}
            onChange={change(editor.setOwner)}
          />
        </SettingsSection>
      ) : null}
      <SettingsSection>
        <FieldCell placeholder="Name" value={editor.name} onChangeText={change(editor.setName)} />
        {editor.asksPrompt ? (
          <FieldCell
            placeholder="What should it do?"
            value={editor.prompt}
            onChangeText={change(editor.setPrompt)}
            multiline
          />
        ) : null}
      </SettingsSection>
      {editor.picksModel ? (
        <SettingsSection>
          <PickerCell
            title="Model"
            value={editor.modelValue}
            options={editor.modelOptions}
            onChange={change(editor.setModel)}
          />
        </SettingsSection>
      ) : null}
      <SettingsSection title="When" footer={editor.summary ?? undefined}>
        <PickerCell
          title="Repeats"
          value={when.repeat}
          options={REPEATS}
          onChange={(repeat) => setWhen({ repeat: repeat as Repeat })}
        />
        {REPEAT_CELLS[when.repeat].map((cell) => cell({ when, onChange: setWhen }))}
        {editor.zoned ? (
          <PickerCell
            title="Time zone"
            value={editor.zoneValue}
            options={editor.zoneOptions}
            onChange={change(editor.setZone)}
          />
        ) : null}
      </SettingsSection>
      {editor.agentTasks && editor.routes ? (
        <Results
          task={task}
          agent={editor.agentTasks}
          agentId={editor.agentId}
          value={editor.destination}
          onChange={change(editor.setDestination)}
        />
      ) : null}
      {editor.needsDeliveries ? (
        <Text size="body" color="mutedForeground" style={{ paddingHorizontal: 8 }}>
          To get results in Otter, set up Messages from your agents in {editor.ownerName}'s
          settings.
        </Text>
      ) : null}
      {editor.error ? (
        <Text size="sm" color="error" accessibilityRole="alert" style={{ paddingHorizontal: 8 }}>
          {editor.error}
        </Text>
      ) : null}
    </Sheet>
  );
}

type WhenProps = { when: WhenForm; onChange: (patch: Partial<WhenForm>) => void };

const weekdayCell = ({ when, onChange }: WhenProps) => (
  <PickerCell
    key="weekday"
    title="Day"
    value={String(when.weekday)}
    options={WEEKDAY_OPTIONS}
    onChange={(day) => onChange({ weekday: Number(day) })}
  />
);

const monthDayCell = ({ when, onChange }: WhenProps) => (
  <PickerCell
    key="month-day"
    title="Day"
    value={String(when.monthDay)}
    options={MONTH_DAY_OPTIONS}
    onChange={(day) => onChange({ monthDay: Number(day) })}
  />
);

const timeCell = ({ when, onChange }: WhenProps) => (
  <DateCell
    key="time"
    title="At"
    value={timeDate(when.time)}
    onChange={(date) => onChange({ time: `${pad(date.getHours())}:${pad(date.getMinutes())}` })}
  />
);

const everyCell = ({ when, onChange }: WhenProps) => (
  <StepperCell
    key="every"
    title={`Every ${when.every}`}
    value={when.every}
    min={1}
    max={999}
    onChange={(every) => onChange({ every })}
  />
);

const unitCell = ({ when, onChange }: WhenProps) => (
  <SegmentedCell
    key="unit"
    value={when.unit}
    options={UNIT_OPTIONS}
    onChange={(unit) => onChange({ unit: unit as WhenForm["unit"] })}
  />
);

const onceCell = ({ when, onChange }: WhenProps) => (
  <DateCell
    key="once"
    title="On"
    date
    value={new Date(when.once)}
    from={new Date()}
    onChange={(date) => onChange({ once: localDateTime(date) })}
  />
);

const cronCell = ({ when, onChange }: WhenProps) => (
  <FieldCell
    key="cron"
    placeholder="minute hour day month weekday"
    label="Cron expression"
    value={when.cron}
    onChangeText={(cron) => onChange({ cron })}
    mono
  />
);

const REPEAT_CELLS: Record<Repeat, ((props: WhenProps) => ReactElement)[]> = {
  daily: [timeCell],
  weekdays: [timeCell],
  weekly: [weekdayCell, timeCell],
  monthly: [monthDayCell, timeCell],
  interval: [everyCell, unitCell],
  once: [onceCell],
  cron: [cronCell],
};

/** Where results go: Otter, a channel and who on it, a webhook, or nowhere. */
function Results({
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
  return (
    <SettingsSection title="Send results to">
      <View>
        <PickerCell
          value={value.pick}
          options={resultsOptions(task, agent)}
          onChange={(pick) => onChange(pickDestination(value, pick, task, agent))}
        />
        <Text
          size="body"
          color="mutedForeground"
          style={{ paddingHorizontal: 16, paddingBottom: 12, marginTop: -4 }}
        >
          {resultsDescription(value, channel)}
        </Text>
      </View>
      {channel && channel.accounts.length > 1 ? (
        <PickerCell
          title="Sent as"
          value={account ?? ""}
          options={channel.accounts.map((a) => ({ value: a, label: a }))}
          onChange={(next) => set({ account: next })}
        />
      ) : null}
      {channel ? (
        <View>
          <FieldCell
            placeholder={targetHint(channel.id)}
            label={`Who on ${channel.label}`}
            value={value.to}
            onChangeText={(to) => set({ to })}
            mono
          />
          {suggestions.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 8 }}
            >
              {suggestions.map((t) => (
                <Chip
                  key={`${t.accountId}|${t.target}`}
                  text={t.label ?? t.target}
                  selected={value.to === t.target}
                  onPress={() => set({ to: t.target })}
                />
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}
      {value.pick === "webhook" ? (
        <FieldCell
          placeholder="https://example.com/hooks/otter"
          label="Webhook address"
          value={value.url}
          onChangeText={(url) => set({ url })}
          url
        />
      ) : null}
    </SettingsSection>
  );
}
