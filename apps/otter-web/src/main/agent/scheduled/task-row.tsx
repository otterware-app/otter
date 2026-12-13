import { useEffect, useRef } from "react";
import { CircleAlertIcon, LockIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { Spinner } from "@otter/ui/components/spinner";
import { AgentAvatar } from "../agent-providers";
import { scheduleText } from "@otter/client/agents/scheduled-text";
import { cn } from "@otter/ui/lib/utils";
import {
  managedNote,
  taskProblem,
  taskWhen,
  useAgentName,
} from "@otter/client/agents/agent-scheduled";

export function TaskRow({
  task,
  now,
  selected,
  onOpen,
}: {
  task: ScheduledTask;
  now: number;
  selected: boolean;
  onOpen: () => void;
}) {
  const agentName = useAgentName();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!selected || !ref.current) return;
    ref.current.scrollIntoView({ block: "nearest" });
    // Arrowed to from another row: focus follows, so Enter opens this one.
    if (
      document.activeElement instanceof HTMLElement &&
      "taskRow" in document.activeElement.dataset
    )
      ref.current.focus({ preventScroll: true });
  }, [selected]);
  const next = taskWhen(task, now);
  const problem = taskProblem(task);
  const when =
    next?.kind === "running" ? (
      <span className="flex items-center gap-1.5 text-info-foreground">
        <Spinner aria-hidden className="size-3 text-current" />
        {next.text}
      </span>
    ) : next?.kind === "auto-paused" || next?.kind === "failed" ? (
      <span className="text-warning-foreground">{next.text}</span>
    ) : (
      next?.text
    );
  return (
    <button
      ref={ref}
      type="button"
      data-task-row=""
      onClick={onOpen}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-0.5 rounded-lg px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring",
        selected ? "bg-sidebar-row-active" : "hover:bg-sidebar-row-hover",
      )}
    >
      <span className="flex min-w-0 items-center gap-2 text-body">
        <AgentAvatar id={task.provider} agent={task.agent} className="size-4 shrink-0" />
        <span
          className={cn(
            "min-w-0 truncate font-medium",
            task.enabled ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {task.name}
        </span>
        {problem ? (
          <CircleAlertIcon
            aria-label={problem}
            className="size-3.5 shrink-0 text-warning-foreground"
          />
        ) : null}
        {task.managedBy ? (
          <LockIcon
            aria-label={managedNote(task.managedBy)}
            className="size-3 shrink-0 text-faint-foreground"
          />
        ) : null}
        <span className="ms-auto shrink-0 ps-2 text-xs tabular-nums text-muted-foreground">
          {when}
        </span>
      </span>
      <span className="truncate ps-6 text-xs text-muted-foreground">
        {scheduleText(task.schedule)} · {agentName(task.provider, task.agent)}
      </span>
    </button>
  );
}
