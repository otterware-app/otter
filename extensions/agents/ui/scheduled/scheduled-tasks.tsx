import { useState, type ReactNode } from "react";
import { PlusIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { useNow } from "../../client/chat-shelves.ts";
import { useWidth } from "@otter/otter-web/extension-kit/use-width";
import { Button } from "@otter/ui/components/button";
import { filterChip } from "@otter/ui/components/chip";
import { SearchField } from "@otter/ui/components/search-field";
import { TitleBar } from "@otter/ui/components/title-bar";
import {
  canCreateTasks,
  keyOf,
  taskAgents,
  useAgentName,
  useAllTaskRuns,
  useLastVisit,
  useScheduledTasks,
} from "../../client/agent-scheduled.ts";
import {
  SHOW_ALL,
  inOverview,
  showsAll,
  taskGroups,
  taskKeys,
  taskOutcome,
  type OverviewFilter,
} from "../../client/scheduled-overview.ts";
import { AgentAvatar } from "../agent-providers";
import { TaskDialog } from "./task-dialog";
import { TaskEditor } from "./task-editor";
import { TaskList } from "./task-list";
import { adjacentKey, useTaskNavigation } from "./navigation";

export function ScheduledTasksView({
  taskKey,
  onOpenTask,
  titleLeading,
  titleTrailing,
  onSelectChat,
}: {
  /** The task shown (`provider:id`); null for the list. */
  taskKey: string | null;
  onOpenTask: (key: string | null) => void;
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  onSelectChat: (chatId: string) => void;
}) {
  const query = useScheduledTasks("live");
  const agents = query.data ?? [];
  const now = useNow(30_000);
  const agentName = useAgentName();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<OverviewFilter>(SHOW_ALL);
  const runs = useAllTaskRuns(agents);
  const lastVisit = useLastVisit();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [width, measure] = useWidth(Infinity);

  const tasks = agents.flatMap((a) => a.tasks);
  const rowOf = (task: ScheduledTask) => {
    const outcome = taskOutcome(task, runs.get(keyOf(task)));
    const { run } = outcome;
    const isNew =
      lastVisit !== null &&
      run !== undefined &&
      run.at + (run.durationMs ?? 0) > lastVisit &&
      !opened.has(`${keyOf(task)}:${run.id}`);
    return { outcome, isNew };
  };
  const rows = new Map(tasks.map((task) => [keyOf(task), rowOf(task)]));
  const groups = taskGroups(
    tasks.filter((task) =>
      inOverview(task, filter, {
        agent: agentName(task.provider, task.agent),
        ...rows.get(keyOf(task))!,
      }),
    ),
  );
  const newCount = [...rows.values()].filter((row) => row.isNew).length;
  const keys = taskKeys(groups);

  const open = (key: string | null) => {
    const run = key && rows.get(key)?.outcome.run;
    if (run) setOpened((before) => new Set(before).add(`${key}:${run.id}`));
    onOpenTask(key);
  };
  const freshKeys = () => new Set([...rows].flatMap(([key, row]) => (row.isNew ? [key] : [])));
  const showAll = () => setFilter(SHOW_ALL);
  useTaskNavigation(() => {
    if (showsAll(filter)) return false;
    showAll();
  });

  const current = taskKey ? tasks.find((task) => keyOf(task) === taskKey) : undefined;
  const onCreate = canCreateTasks(agents) ? () => setCreating(true) : undefined;
  const wide = width >= WIDE;

  const filters =
    tasks.length > 0 ? (
      <div
        role="group"
        aria-label="Show"
        className="no-drag flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
      >
        {taskAgents(tasks).map(([key, { task, count }]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter.agent === key}
            onClick={() => setFilter({ ...filter, agent: filter.agent === key ? null : key })}
            className={`${filterChip(filter.agent === key)} shrink-0`}
          >
            <AgentAvatar id={task.provider} agent={task.agent} className="size-3.5" />
            {agentName(task.provider, task.agent)}
            <span className="font-normal tabular-nums text-muted-foreground">{count}</span>
          </button>
        ))}
        {newCount > 0 || filter.fresh ? (
          <button
            type="button"
            aria-pressed={Boolean(filter.fresh)}
            onClick={() => setFilter({ ...filter, fresh: filter.fresh ? null : freshKeys() })}
            className={`${filterChip(Boolean(filter.fresh))} shrink-0`}
          >
            New
            <span className="font-normal tabular-nums text-muted-foreground">{newCount}</span>
          </button>
        ) : null}
      </div>
    ) : null;

  return (
    <div ref={measure} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        <h1 className="shrink-0 text-sm font-medium text-foreground font-reading">
          Scheduled tasks
        </h1>
        {tasks.length > 0 ? (
          <span className="text-sm tabular-nums text-muted-foreground">{tasks.length}</span>
        ) : null}
        <span className="flex-1" />
        {wide ? filters : null}
        {tasks.length > 0 ? (
          <SearchField
            size="sm"
            aria-label="Search tasks and results"
            placeholder="Search"
            value={filter.search}
            onChange={(e) => setFilter({ ...filter, search: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !filter.search) return;
              e.stopPropagation();
              setFilter({ ...filter, search: "" });
            }}
            onClear={filter.search ? () => setFilter({ ...filter, search: "" }) : undefined}
            className="no-drag w-44 shrink"
          />
        ) : null}
        {onCreate ? (
          <Button size="sm" onClick={onCreate} className="shrink-0">
            <PlusIcon />
            New task
          </Button>
        ) : null}
      </TitleBar>
      {!wide && filters ? <div className="shrink-0 px-4 pt-3 pb-1">{filters}</div> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TaskList
          query={query}
          groups={groups}
          rows={rows}
          problems={showsAll(filter)}
          now={now}
          current={taskKey}
          onOpen={open}
          onCreate={onCreate}
          onShowAll={showAll}
        />
      </div>
      {taskKey && !query.isLoading ? (
        <TaskDialog
          taskKey={taskKey}
          task={current}
          agent={agents.find((a) => a.provider === current?.provider)}
          agents={agents}
          now={now}
          onStep={(step) => {
            const next = adjacentKey(keys, taskKey, step);
            if (next) open(next);
          }}
          onClose={() => open(null)}
          onSelectChat={onSelectChat}
        />
      ) : null}
      {creating ? (
        <TaskEditor
          task={null}
          agents={agents}
          onClose={() => setCreating(false)}
          onCreated={open}
        />
      ) : null}
    </div>
  );
}

/** From here the filters fit beside the title. */
const WIDE = 880;
