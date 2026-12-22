import { shortAgo, useNow } from "../../client/chat-shelves.ts";
import { useChats } from "../../client/chat-store.ts";
import {
  deleteTask,
  deliveryText,
  enableTask,
  keyOf,
  managedNote,
  modelName,
  runTaskNow,
  taskCallout,
  taskEditable,
  taskNext,
  taskResults,
  useAgentName,
  useScheduledTasks,
  useTaskAction,
  useTaskModels,
} from "../../client/agent-scheduled.ts";
import { scheduleText } from "../../client/scheduled-text.ts";
import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { Button } from "@otter/ui-native/components/button";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import {
  SettingsButton,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme, type ColorToken } from "@otter/ui-native/theme";
import { Stack, router, useLocalSearchParams, useIsFocused } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import { openChat } from "@otter/otter-agents-mobile/extension-kit/frame/navigation";
import { RunHistory } from "./run-history.tsx";
import { confirmDelete } from "./task-row.tsx";

/** One scheduled task (TaskScreen.swift): when it runs next, what it does, and what its past runs wrote. */
export function TaskScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const focused = useIsFocused();
  const query = useScheduledTasks(focused ? "live" : "paused");
  const agents = query.data ?? [];
  const task = agents.flatMap((a) => a.tasks).find((t) => keyOf(t) === id);
  const agent = task && agents.find((a) => a.provider === task.provider);
  if (task && agent) return <TaskPage task={task} agent={agent} />;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8 }}>
      <Stack.Screen options={{ title: "" }} />
      {query.isLoading ? (
        <Spinner />
      ) : (
        <>
          <Text size="xl" weight="semibold">
            This task is gone
          </Text>
          <Button title="All scheduled tasks" variant="ghost-muted" onPress={() => router.back()} />
        </>
      )}
    </View>
  );
}

type TaskProps = { task: ScheduledTask; agent: AgentScheduledTasks };

function TaskPage({ task, agent }: TaskProps) {
  const now = useNow(30_000);
  const agentName = useAgentName();
  const name = agentName(task.provider, task.agent);
  const conversations = useChats((s) => s.conversations);
  const results = taskResults(conversations, task);
  const callout = taskCallout(task, now);
  return (
    <SettingsPage>
      <Stack.Screen options={{ title: "" }} />
      <TaskHeading task={task} now={now} />
      <LockNote task={task} readOnly={agent.readOnly} gateway={agentName(task.provider)} />
      {callout ? (
        <Note
          icon={task.autoPaused ? "pause.circle" : "exclamationmark.circle"}
          text={callout}
          tone={task.autoPaused ? "warningForeground" : "error"}
        />
      ) : null}
      {task.deliveryProblem ? (
        <Note
          icon="exclamationmark.triangle"
          text={task.deliveryProblem}
          tone="warningForeground"
        />
      ) : null}
      <TaskActions task={task} agent={agent} />
      <TaskText task={task} agentName={name} />
      <TaskFacts task={task} agentName={name} />
      {results.length > 0 ? (
        <SettingsSection title="Results in Otter">
          {results.map((chat) => (
            <SettingsRow
              key={chat.id}
              title={chat.title || "New chat"}
              icon="text.bubble"
              value={shortAgo(chat.updatedAt, now)}
              onPress={() => openChat(chat.id)}
            />
          ))}
        </SettingsSection>
      ) : null}
      {agent.can.history ? (
        <RunHistory task={task} agent={agent} now={now} />
      ) : (
        <Note text={`${agentName(task.provider)} doesn't keep a history of runs Otter can show.`} />
      )}
    </SettingsPage>
  );
}

function TaskHeading({ task, now }: { task: ScheduledTask; now: number }) {
  const next = taskNext(task, now) ?? (task.enabled ? null : "Paused");
  return (
    <View style={{ gap: 6, paddingHorizontal: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <AgentAvatar agent={task.provider} gatewayAgent={task.agent} size={26} />
        <Text
          size="2xl"
          weight="semibold"
          accessibilityRole="header"
          style={{ flex: 1, letterSpacing: -0.3 }}
        >
          {task.name}
        </Text>
      </View>
      {next ? (
        <Text size="md" color={task.running ? "infoForeground" : "mutedForeground"}>
          {next}
        </Text>
      ) : null}
      {task.description && task.prompt ? (
        <Text size="md" color="mutedForeground">
          {task.description}
        </Text>
      ) : null}
    </View>
  );
}

function LockNote({
  task,
  readOnly,
  gateway,
}: {
  task: ScheduledTask;
  readOnly: string | undefined;
  gateway: string;
}) {
  if (task.managedBy) return <Note icon="lock" text={managedNote(task.managedBy)} />;
  if (readOnly) return <Note icon="lock" text={readOnly} />;
  if (task.schedule.kind !== "other") return null;
  return (
    <Note icon="lock" text={`Otter can't change this kind of schedule: change it in ${gateway}.`} />
  );
}

function TaskActions({ task, agent }: TaskProps) {
  const action = useTaskAction();
  const locked = Boolean(agent.readOnly);
  const edit = () => router.push({ pathname: "/scheduled/[id]/edit", params: { id: keyOf(task) } });
  const remove = () =>
    confirmDelete(task, async () => {
      await action.mutateAsync(deleteTask(task));
      router.back();
    });
  return (
    <SettingsSection>
      <SettingsSwitchRow
        title={task.enabled ? "Active" : "Paused"}
        value={task.enabled}
        disabled={locked}
        onValueChange={(on) => action.mutate(enableTask(task, on))}
      />
      <SettingsButton
        title={task.running ? "Running…" : "Run now"}
        disabled={task.running || locked}
        onPress={() => action.mutate(runTaskNow(task))}
      />
      {taskEditable(task, agent) ? <SettingsButton title="Edit" onPress={edit} /> : null}
      {!task.managedBy && !locked ? (
        <SettingsButton title="Delete…" destructive onPress={remove} />
      ) : null}
    </SettingsSection>
  );
}

function whatItDoes({ prompt, runs, description }: ScheduledTask, agentName: string) {
  return {
    title: prompt ? "Instructions" : runs ? "What it runs" : "What it does",
    isCommand: Boolean(runs && !prompt),
    text: prompt ?? runs ?? description ?? `It keeps ${agentName} going.`,
  };
}

const isLong = (text: string) => text.length > 360 || text.split("\n").length > 8;

function TaskText({ task, agentName }: { task: ScheduledTask; agentName: string }) {
  const theme = useTheme();
  const [whole, setWhole] = useState(false);
  const { title, isCommand, text } = whatItDoes(task, agentName);
  return (
    <SettingsSection title={title}>
      <View style={{ padding: 16, gap: 8 }}>
        <Text
          size="md"
          selectable
          numberOfLines={whole ? undefined : 8}
          style={isCommand ? { fontFamily: theme.fonts.mono } : undefined}
        >
          {text}
        </Text>
        {isLong(text) && !whole ? (
          <Button title="Show all" variant="link" size="sm" onPress={() => setWhole(true)} />
        ) : null}
      </View>
    </SettingsSection>
  );
}

function TaskFacts({ task, agentName }: { task: ScheduledTask; agentName: string }) {
  const models = useTaskModels(task.provider, task.agent ?? "", Boolean(task.model));
  const condition = task.conditional ? "\nOnly when its own check says so" : "";
  return (
    <SettingsSection>
      <Detail title="Repeats" value={scheduleText(task.schedule) + condition} />
      <Detail title="Agent" value={agentName} />
      {task.model ? <Detail title="Model" value={modelName(models.data, task.model)} /> : null}
      <Detail title="Results" value={deliveryText(task.delivery)} />
      {task.failureAlerts ? (
        <Detail title="Failures reported to" value={task.failureAlerts} />
      ) : null}
    </SettingsSection>
  );
}

function Note({ icon, text, tone }: { icon?: IconName; text: string; tone?: ColorToken }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 8 }}>
      {icon ? (
        <Icon
          name={icon}
          size={14}
          weight="medium"
          color={tone ?? "mutedForeground"}
          style={{ marginTop: 2 }}
        />
      ) : null}
      <Text size="sm" color={tone ?? "mutedForeground"} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

function Detail({ title, value }: { title: string; value: string }) {
  return (
    <View
      accessible
      accessibilityLabel={`${title}, ${value}`}
      style={{
        flexDirection: "row",
        alignItems: "baseline",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 14,
      }}
    >
      <Text size="md" color="mutedForeground">
        {title}
      </Text>
      <Text size="md" style={{ flex: 1, textAlign: "right" }}>
        {value}
      </Text>
    </View>
  );
}
