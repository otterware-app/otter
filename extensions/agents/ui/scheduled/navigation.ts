import type { ScheduledTask } from "@otter/contracts/scheduled";
import {
  useCommandHandlers,
  useCommandScope,
} from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { keyOf } from "../../client/agent-scheduled.ts";

export const SCHEDULED_TASKS = "scheduled";

type TaskId = Pick<ScheduledTask, "provider" | "id">;

export function adjacentTask(
  tasks: readonly TaskId[],
  current: string | null,
  step: 1 | -1,
): string | undefined {
  const index = tasks.findIndex((task) => keyOf(task) === current);
  const next = index < 0 ? (step === 1 ? 0 : tasks.length - 1) : index + step;
  const task = tasks[Math.min(tasks.length - 1, Math.max(0, next))];
  return task && keyOf(task);
}

export function useTaskNavigation(
  tasks: ScheduledTask[],
  current: string | null,
  split: boolean,
  onOpen: (key: string | null) => void,
) {
  const move = (step: 1 | -1) => {
    const next = split ? adjacentTask(tasks, current, step) : undefined;
    if (next === undefined) return false;
    onOpen(next);
  };
  useCommandScope("agents.scheduled");
  useCommandHandlers({
    "scheduled.next": () => move(1),
    "scheduled.previous": () => move(-1),
    "scheduled.back": () => {
      if (!current) return false;
      onOpen(null);
    },
  });
}
