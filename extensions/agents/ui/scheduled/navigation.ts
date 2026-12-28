import {
  useCommandHandlers,
  useCommandScope,
} from "@otter/otter-web/extension-kit/keybindings/dispatch";

export const SCHEDULED_TASKS = "scheduled";

export function adjacentKey(
  keys: readonly string[],
  current: string | null,
  step: 1 | -1,
): string | undefined {
  const index = current === null ? -1 : keys.indexOf(current);
  const next = index < 0 ? (step === 1 ? 0 : keys.length - 1) : index + step;
  return keys[Math.min(keys.length - 1, Math.max(0, next))];
}

export const taskRow = (key: string) =>
  document.querySelector<HTMLElement>(`[data-task-row="${CSS.escape(key)}"]`);

/** The arrows move between the list's rows; Escape goes `back`. */
export function useTaskNavigation(back: () => boolean | void) {
  const move = (step: 1 | -1) => {
    const keys = [...document.querySelectorAll<HTMLElement>("[data-task-row]")].map(
      (row) => row.dataset.taskRow!,
    );
    const focused = document.activeElement?.closest<HTMLElement>("[data-task]")?.dataset.task;
    const next = adjacentKey(keys, focused ?? null, step);
    if (next === undefined) return false;
    taskRow(next)?.focus();
  };
  useCommandScope("agents.scheduled");
  useCommandHandlers({
    "scheduled.next": () => move(1),
    "scheduled.previous": () => move(-1),
    "scheduled.back": back,
  });
}
