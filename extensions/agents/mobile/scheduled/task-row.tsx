import {
  deleteTask,
  enableTask,
  keyOf,
  runTaskNow,
  taskProblem,
  taskWhen,
  useAgentName,
  useTaskAction,
} from "../../client/agent-scheduled.ts";
import { scheduleText } from "../../client/scheduled-text.ts";
import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { Icon } from "@otter/ui-native/components/icon";
import { SwipeRow } from "@otter/ui-native/components/swipe-row";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme, type ColorToken } from "@otter/ui-native/theme";
import { Link, router } from "expo-router";
import { ActionSheetIOS, Pressable, View } from "react-native";

import { AgentAvatar } from "@otter/otter-agents-mobile/extension-kit/agents/agent-avatar";
import { HeldRow } from "@otter/otter-agents-mobile/extension-kit/frame/held-row";

/** Asks before deleting a task, as the Swift app's confirmation dialog. */
export function confirmDelete(task: ScheduledTask, onDelete: () => void) {
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: `Delete “${task.name}”?`,
      message:
        "It stops running, and its agent forgets it. What it already sent stays where it went.",
      options: ["Delete", "Cancel"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
    },
    (index) => {
      if (index === 0) onDelete();
    },
  );
}

const WHEN_COLOR: Record<string, ColorToken> = {
  running: "infoForeground",
  "auto-paused": "warningForeground",
  failed: "warningForeground",
};

const ANNOUNCED_STATES = new Set(["running", "paused", "auto-paused"]);

function useRowActions(task: ScheduledTask, agent: AgentScheduledTasks | undefined) {
  const action = useTaskAction();
  const locked = Boolean(agent?.readOnly);
  const toggle = () => {
    haptics.tap();
    action.mutate(enableTask(task, !task.enabled));
  };
  return {
    locked,
    deletable: !locked && !task.managedBy,
    run: () => action.mutate(runTaskNow(task)),
    toggle: task.enabled
      ? ({ title: "Pause", swipeIcon: "pause.fill", menuIcon: "pause", run: toggle } as const)
      : ({
          title: "Resume",
          swipeIcon: "play.fill",
          menuIcon: "play.circle",
          run: toggle,
        } as const),
    remove: () => confirmDelete(task, () => action.mutate(deleteTask(task))),
  };
}

export function TaskRow({
  task,
  agent,
  now,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks | undefined;
  now: number;
}) {
  const theme = useTheme();
  const when = taskWhen(task, now);
  const { locked, deletable, run, toggle, remove } = useRowActions(task, agent);
  const href = { pathname: "/scheduled/[id]" as const, params: { id: keyOf(task) } };
  const activity = task.enabled ? "Active" : "Paused";

  const runActions = task.running ? [] : [{ name: "Run now", run }];
  const changeActions = locked ? [] : [...runActions, { name: toggle.title, run: toggle.run }];
  const deleteActions = deletable ? [{ name: "Delete…", run: remove }] : [];

  return (
    <HeldRow
      open={() => router.push(href)}
      value={when && ANNOUNCED_STATES.has(when.kind) ? undefined : activity}
      actions={[...changeActions, ...deleteActions]}
    >
      <SwipeRow
        leading={
          locked
            ? undefined
            : {
                title: toggle.title,
                icon: toggle.swipeIcon,
                tint: theme.colors.primary,
                onPerform: toggle.run,
              }
        }
        trailing={
          deletable
            ? { title: "Delete", icon: "trash", tint: theme.colors.error, onPerform: remove }
            : undefined
        }
      >
        <View style={{ paddingHorizontal: 18 }}>
          <Link href={href} asChild>
            <Link.Trigger>
              <Pressable accessibilityRole="button">
                <TaskCard task={task} when={when} />
              </Pressable>
            </Link.Trigger>
            <Link.Preview style={{ backgroundColor: theme.colors.canvas }} />
            <Link.Menu>
              {locked ? null : (
                <Link.MenuAction icon="play" disabled={task.running} onPress={run}>
                  Run now
                </Link.MenuAction>
              )}
              {locked ? null : (
                <Link.MenuAction icon={toggle.menuIcon} onPress={toggle.run}>
                  {toggle.title}
                </Link.MenuAction>
              )}
              {deletable ? (
                <Link.MenuAction icon="trash" destructive onPress={remove}>
                  Delete…
                </Link.MenuAction>
              ) : null}
            </Link.Menu>
          </Link>
        </View>
      </SwipeRow>
    </HeldRow>
  );
}

function TaskCard({ task, when }: { task: ScheduledTask; when: ReturnType<typeof taskWhen> }) {
  const theme = useTheme();
  const agentName = useAgentName();
  const preview = task.prompt ?? task.description ?? task.runs;
  return (
    <View
      style={{
        gap: 6,
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderRadius: 20,
        borderCurve: "continuous",
        backgroundColor: theme.colors.card,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <AgentAvatar agent={task.provider} gatewayAgent={task.agent} size={18} />
        <Text
          size="base"
          weight="medium"
          color={task.enabled ? "foreground" : "mutedForeground"}
          numberOfLines={1}
          style={{ flex: 1 }}
        >
          {task.name}
        </Text>
        <TaskMark task={task} />
      </View>
      {preview ? (
        <Text size="sm" color="mutedForeground" numberOfLines={2}>
          {preview}
        </Text>
      ) : null}
      <Text size="body" color="faintForeground" numberOfLines={1}>
        {`${agentName(task.provider, task.agent)} · ${scheduleText(task.schedule)}`}
        {when ? (
          <Text size="body" color={WHEN_COLOR[when.kind] ?? "faintForeground"}>
            {` · ${when.text}`}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}

function TaskMark({ task }: { task: ScheduledTask }) {
  if (taskProblem(task))
    return (
      <View accessible accessibilityLabel="Needs attention">
        <Icon name="exclamationmark.circle" size={14} weight="semibold" color="warningForeground" />
      </View>
    );
  return task.managedBy ? <Icon name="lock" size={12} color="faintForeground" /> : null;
}
