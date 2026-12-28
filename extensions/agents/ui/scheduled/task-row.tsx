import { PauseIcon, PlayIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { IconButton } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  enableTask,
  keyOf,
  runTaskNow,
  useAgentName,
  useTaskAction,
} from "../../client/agent-scheduled.ts";
import { shortAgo } from "../../client/chat-shelves.ts";
import { cadenceText, type TaskOutcome } from "../../client/scheduled-overview.ts";
import { AgentAvatar } from "../agent-providers";

export function TaskRow({
  task,
  outcome,
  isNew,
  locked,
  stale,
  current,
  now,
  onOpen,
}: {
  task: ScheduledTask;
  outcome: TaskOutcome;
  isNew: boolean;
  /** Its agent doesn't let Otter change it, or can't be reached. */
  locked: boolean;
  stale: boolean;
  current: boolean;
  now: number;
  onOpen: () => void;
}) {
  const agentName = useAgentName();
  const cadence = cadenceText(task);
  const problem = outcome.kind === "problem";
  return (
    <div data-task={keyOf(task)} className={cn("group relative @container", stale && "opacity-60")}>
      <button
        type="button"
        data-task-row={keyOf(task)}
        onClick={onOpen}
        aria-haspopup="dialog"
        className={cn(
          "grid w-full cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg py-1 ps-6 pe-3 text-left text-body outline-none group-hover:bg-sidebar-row-hover focus-visible:bg-row-highlight @3xl:grid-cols-[1rem_16rem_8rem_minmax(0,1fr)_3.5rem]",
          current && "bg-row-highlight",
        )}
      >
        {isNew ? (
          <span
            role="img"
            aria-label="New"
            className="absolute start-2.5 top-2.5 size-1.5 rounded-full bg-primary"
          />
        ) : null}
        <AgentAvatar id={task.provider} agent={task.agent} className="size-4" />
        <span className="sr-only">{agentName(task.provider, task.agent)}</span>
        <span
          className={cn(
            "truncate",
            isNew ? "font-semibold" : "font-medium",
            task.enabled ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {task.name}
        </span>
        <span
          title={cadence}
          className="truncate text-end text-xs tabular-nums text-muted-foreground @max-3xl:max-w-40 @3xl:text-start"
        >
          {cadence}
        </span>
        <span
          title={outcome.text}
          className={cn(
            "truncate @max-3xl:col-start-2 @max-3xl:row-start-2",
            problem
              ? "text-warning-foreground"
              : outcome.kind === "result" && isNew
                ? "text-foreground"
                : outcome.kind === "result"
                  ? "text-muted-foreground"
                  : "text-faint-foreground",
          )}
        >
          {outcome.text || "\u00a0"}
        </span>
        <span
          className={cn(
            "flex justify-end text-xs tabular-nums @max-3xl:col-start-3 @max-3xl:row-start-2",
            locked ? null : "group-focus-within:invisible group-hover:invisible",
            problem ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {task.running ? (
            <Spinner aria-label="Running" className="size-3 text-info-foreground" />
          ) : outcome.at ? (
            shortAgo(outcome.at, now)
          ) : null}
        </span>
      </button>
      {locked ? null : <RowActions task={task} />}
    </div>
  );
}

function RowActions({ task }: { task: ScheduledTask }) {
  const action = useTaskAction();
  const toggle = task.enabled ? "Pause" : "Turn on";
  return (
    <span className="absolute end-2 bottom-0.5 flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
      <HintTooltip label="Run now">
        <IconButton
          label={`Run ${task.name} now`}
          size="icon-xs"
          disabled={action.isPending || task.running}
          onClick={() => action.mutate(runTaskNow(task))}
        >
          <PlayIcon />
        </IconButton>
      </HintTooltip>
      <HintTooltip label={toggle}>
        <IconButton
          label={`${toggle} ${task.name}`}
          size="icon-xs"
          disabled={action.isPending}
          onClick={() => action.mutate(enableTask(task, !task.enabled))}
        >
          {task.enabled ? <PauseIcon /> : <PlayIcon className="text-primary" />}
        </IconButton>
      </HintTooltip>
    </span>
  );
}
