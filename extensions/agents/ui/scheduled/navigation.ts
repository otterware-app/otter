import { useEffect } from "react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { isOverlayOpen, isTypingTarget } from "@otter/otter-web/extension-kit/keybindings/targets";
import { useLatest } from "@otter/client/use-latest";
import { keyOf } from "../../client/agent-scheduled.ts";

export const SCHEDULED_TASKS = "scheduled";

type TaskId = Pick<ScheduledTask, "provider" | "id">;

// null returns to the list. An unhandled key leaves the browser's default action intact.
export function taskShortcut(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "metaKey" | "ctrlKey" | "altKey">,
  tasks: readonly TaskId[],
  current: string | null,
  split: boolean,
): string | null | undefined {
  if (event.defaultPrevented) return;
  if (event.key === "Escape" && current) return null;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (!split || !tasks.length || event.metaKey || event.ctrlKey || event.altKey) return;
  const step = event.key === "ArrowDown" ? 1 : -1;
  const index = tasks.findIndex((task) => keyOf(task) === current);
  if (index < 0) return keyOf(tasks[step === 1 ? 0 : tasks.length - 1]!);
  return keyOf(tasks[Math.min(tasks.length - 1, Math.max(0, index + step))]!);
}

export function useTaskNavigation(
  tasks: ScheduledTask[],
  current: string | null,
  split: boolean,
  onOpen: (key: string | null) => void,
) {
  const latest = useLatest({ tasks, current, split, onOpen });
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      const { tasks, current, split, onOpen } = latest.current;
      const next = taskShortcut(event, tasks, current, split);
      if (next === undefined || document.querySelector('[role="listbox"]')) return;
      if (next === null ? isOverlayOpen() : isTypingTarget(event)) return;
      if (next !== null) event.preventDefault();
      onOpen(next);
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [latest]);
}
