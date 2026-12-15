import { useState, type ReactNode } from "react";
import { CalendarClockIcon, PlusIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { useNow } from "../../client/chat-shelves.ts";
import { EmptyState } from "@otter/ui/components/empty-state";
import { useWidth } from "@otter/otter-web/extension-kit/use-width";
import { Button } from "@otter/ui/components/button";
import {
  NO_FILTER,
  canCreateTasks,
  keyOf,
  matches,
  taskSections,
  useScheduledTasks,
  type TaskFilter,
} from "../../client/agent-scheduled.ts";
import { TaskDetails } from "./task-details";
import { TaskEditor } from "./task-editor";
import { TaskFilterMenu } from "./task-filter-menu";
import { EmptyTasks, TaskList } from "./task-list";
import { useTaskNavigation } from "./navigation";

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
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);

  const tasks = agents.flatMap((a) => a.tasks);
  const [filter, setFilter] = useState<TaskFilter>(NO_FILTER);
  const sections = taskSections(tasks.filter((task) => matches(task, filter)));
  const current = taskKey ? tasks.find((task) => keyOf(task) === taskKey) : undefined;
  const agent = current && agents.find((a) => a.provider === current.provider);
  const onCreate = canCreateTasks(agents) ? () => setEditing("new") : undefined;
  const [width, measure] = useWidth(Infinity);
  const split = width >= SPLIT_WIDTH;
  useTaskNavigation(sections.ordered, taskKey, split, onOpenTask);

  const listHeader = (
    <>
      <h1 className="text-sm font-medium text-foreground font-reading">Scheduled tasks</h1>
      {tasks.length > 0 ? (
        <span className="text-sm tabular-nums text-muted-foreground">{tasks.length}</span>
      ) : null}
      <span className="flex-1" />
      {tasks.length > 0 ? (
        <TaskFilterMenu tasks={tasks} value={filter} onChange={setFilter} />
      ) : null}
      {onCreate ? (
        <Button size="sm" onClick={onCreate}>
          <PlusIcon />
          New task
        </Button>
      ) : null}
    </>
  );

  const list = (
    <TaskList
      query={query}
      sections={sections}
      now={now}
      selectedKey={split ? taskKey : null}
      onOpen={onOpenTask}
      onCreate={onCreate}
      onClearFilter={() => setFilter(NO_FILTER)}
    />
  );

  const page =
    current && agent ? (
      <TaskDetails
        key={taskKey}
        task={current}
        agent={agent}
        now={now}
        onEdit={() => setEditing(current)}
        onDeleted={() => onOpenTask(null)}
        onSelectChat={onSelectChat}
      />
    ) : query.isLoading ? (
      <p className="py-16 text-center text-sm text-muted-foreground">Loading…</p>
    ) : (
      <EmptyTasks
        title="This task is gone"
        body="It was deleted, or its agent can't be reached right now."
        action={
          <Button size="sm" onClick={() => onOpenTask(null)}>
            All scheduled tasks
          </Button>
        }
      />
    );

  const toolbar =
    "drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-4";
  return (
    <div ref={measure} className="flex min-h-0 min-w-0 flex-1">
      {split ? (
        <>
          <div className="sidebar-slide flex w-[23rem] min-w-[calc(20rem+var(--workspace-pane-leading,0px))] shrink-0 flex-col [transition-property:min-width]">
            <div data-toolbar="" className={toolbar}>
              {titleLeading}
              {listHeader}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto border-r border-(--panel-edge)">
              {list}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div data-toolbar="" className={toolbar}>
              <span className="flex-1" />
              {titleTrailing}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {taskKey ? (
                page
              ) : (
                <EmptyState
                  className="h-full"
                  icon={CalendarClockIcon}
                  title="Select a task"
                  description="Its schedule, history and results show here."
                />
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div data-toolbar="" className={toolbar}>
            {titleLeading}
            {taskKey ? (
              <>
                <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => onOpenTask(null)}
                    className="no-drag shrink-0 cursor-pointer rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    Scheduled tasks
                  </button>
                  <span aria-hidden className="text-faint-foreground">
                    /
                  </span>
                  <span aria-current="page" className="truncate font-medium text-foreground">
                    {current?.name}
                  </span>
                </nav>
                <span className="flex-1" />
              </>
            ) : (
              listHeader
            )}
            {titleTrailing}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {taskKey ? page : <div className="mx-auto w-full max-w-3xl">{list}</div>}
          </div>
        </div>
      )}
      {editing ? (
        <TaskEditor
          task={editing === "new" ? null : editing}
          agents={agents}
          onClose={() => setEditing(null)}
          onCreated={onOpenTask}
        />
      ) : null}
    </div>
  );
}

/** The list (23rem) and a task page beside it. */
const SPLIT_WIDTH = 880;
