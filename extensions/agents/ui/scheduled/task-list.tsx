import { CalendarClockIcon, PlusIcon } from "lucide-react";
import { readableError } from "@otter/client/errors";
import { Button } from "@otter/ui/components/button";
import { EmptyState } from "@otter/ui/components/empty-state";
import { keyOf, scheduledEmpty, useScheduledTasks } from "../../client/agent-scheduled.ts";
import type { TaskGroup, TaskOutcome } from "../../client/scheduled-overview.ts";
import { NeedsYou } from "./needs-you";
import { TaskRow } from "./task-row";

export function TaskList({
  query,
  groups,
  rows,
  problems,
  current,
  now,
  onOpen,
  onCreate,
  onShowAll,
}: {
  query: ReturnType<typeof useScheduledTasks>;
  groups: TaskGroup[];
  rows: ReadonlyMap<string, { outcome: TaskOutcome; isNew: boolean }>;
  problems: boolean;
  current: string | null;
  now: number;
  onOpen: (key: string) => void;
  onCreate?: () => void;
  onShowAll: () => void;
}) {
  const agents = query.data ?? [];
  const empty = scheduledEmpty(
    query,
    agents,
    groups.flatMap((group) => group.tasks),
  );
  const onRetry = () => void query.refetch();
  return (
    <div className="flex flex-col px-(--workspace-gap) pt-(--workspace-gap) pb-16">
      {problems ? <NeedsYou agents={agents} onOpen={onOpen} onRetry={onRetry} /> : null}
      {empty ? (
        <NoTasks
          kind={empty}
          error={query.error}
          onCreate={onCreate}
          onShowAll={onShowAll}
          onRetry={onRetry}
        />
      ) : (
        groups.map(({ id, title, tasks }) => (
          <section key={id} className="flex flex-col pt-2">
            <h2 className="flex h-8 items-center gap-2 px-6 text-xs font-medium text-foreground">
              {title}
              <span className="font-normal tabular-nums text-muted-foreground">{tasks.length}</span>
            </h2>
            {tasks.map((task) => {
              const agent = agents.find((a) => a.provider === task.provider);
              return (
                <TaskRow
                  key={keyOf(task)}
                  task={task}
                  {...rows.get(keyOf(task))!}
                  stale={Boolean(agent?.error)}
                  locked={Boolean(agent?.error || agent?.readOnly)}
                  current={keyOf(task) === current}
                  now={now}
                  onOpen={() => onOpen(keyOf(task))}
                />
              );
            })}
          </section>
        ))
      )}
    </div>
  );
}

function NoTasks({
  kind,
  error,
  onCreate,
  onShowAll,
  onRetry,
}: {
  kind: NonNullable<ReturnType<typeof scheduledEmpty>>;
  error: unknown;
  onCreate?: () => void;
  onShowAll: () => void;
  onRetry: () => void;
}) {
  if (kind === "loading")
    return <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>;
  const says = {
    error: {
      title: "Couldn't read the tasks",
      description: readableError(error),
      actions: (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      ),
    },
    "no-agents": {
      title: "No agent here runs tasks on a schedule",
      description:
        "Connect OpenClaw, Hermes or varys in Settings, and the tasks they run on their own show up here.",
      actions: null,
    },
    nothing: {
      title: "Nothing scheduled yet",
      description: "Ask an agent to do something every morning, or make a task here.",
      actions: onCreate ? (
        <Button size="sm" onClick={onCreate}>
          <PlusIcon />
          New task
        </Button>
      ) : null,
    },
    "no-match": {
      title: "No tasks match",
      description: "Search looks in names, agents and what tasks last said.",
      actions: (
        <Button size="sm" onClick={onShowAll}>
          Show all
        </Button>
      ),
    },
  }[kind];
  return <EmptyState className="py-16" icon={CalendarClockIcon} {...says} />;
}
