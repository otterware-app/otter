import { readableError } from "@otter/client/errors";
import type { TodoistTask } from "@otter/contracts/todoist";
import { useState } from "react";
import { toast } from "@otter/ui/components/toast";
import { CheckIcon, ExternalLinkIcon, RefreshCwIcon, PencilIcon } from "lucide-react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import { useTodoistApi } from "./session";
import { useTodoistStatus, useTodoistProjects, useTasks } from "./queries";
import { useTaskActions } from "./task-actions";
import { Choice, ConnectTodoist } from "./task-fields";
import { taskScope } from "./task-model";

const taskUrl = (id: string) => `https://app.todoist.com/app/task/${encodeURIComponent(id)}`;

export function TaskBrowser({
  current,
  onClose,
  onCreate,
  onEdit,
}: {
  current: () => boolean;
  onClose: () => void;
  onCreate: () => void;
  onEdit: (task: TodoistTask) => void;
}) {
  const todoistApi = useTodoistApi();
  const status = useTodoistStatus();
  const connected = status.data?.connected === true;
  const projects = useTodoistProjects(connected);
  const [project, setProject] = useState("");
  const [view, setView] = useState("all");
  const [filterText, setFilterText] = useState("");
  const [appliedFilter, setAppliedFilter] = useState("");
  const actions = useTaskActions(current);
  const scope = connected ? taskScope(view, project, appliedFilter) : null;
  const tasks = useTasks(scope);
  const rows = scope ? (tasks.data?.pages.flatMap((page) => page.results) ?? []) : [];
  const complete = (task: TodoistTask) =>
    actions.run(
      task.id,
      (id) => todoistApi.completeTodoistTask(task.id, id),
      () =>
        toast.success(
          task.due?.is_recurring ? "Task completed; next occurrence scheduled" : "Task completed",
        ),
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !actions.busy()) onClose();
      }}
      title="Todoist"
      description="Your active tasks. Completing a recurring task schedules its next occurrence."
      size="xl"
    >
      <div className="flex items-center gap-2">
        <Choice
          label="Task view"
          value={view === "all" ? "" : view}
          onChange={(v) => setView(v || "all")}
          empty="All tasks"
          options={[
            { id: "today", name: "Today & overdue" },
            { id: "upcoming", name: "Upcoming · 7 days" },
            { id: "filter", name: "Search & filters" },
          ]}
        />
        {view === "all" ? (
          <Choice
            label="Todoist project"
            value={project}
            onChange={setProject}
            options={projects.data ?? []}
            empty="All projects"
          />
        ) : null}
        <IconButton
          label="Refresh Todoist"
          disabled={!scope || tasks.isFetching || projects.isFetching}
          onClick={() => {
            void tasks.refetch();
            void projects.refetch();
          }}
        >
          <RefreshCwIcon className="size-4" />
        </IconButton>
        <Button
          size="sm"
          variant="primary"
          disabled={!connected || actions.pending}
          onClick={onCreate}
        >
          New task
        </Button>
      </div>
      {view === "filter" ? (
        <form
          className="flex gap-2"
          onKeyDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedFilter(filterText.trim());
          }}
        >
          <Input
            aria-label="Todoist search or filter"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            maxLength={1024}
            placeholder="search: proposal, or p1 & @work"
          />
          <Button type="submit" disabled={!filterText.trim()}>
            Apply
          </Button>
        </form>
      ) : null}
      {view === "filter" ? (
        <p className="text-xs text-muted-foreground">
          Use search: followed by words, or a{" "}
          <a
            className="underline"
            href="https://todoist.com/help/articles/introduction-to-filters-V98wIH"
            target="_blank"
            rel="noreferrer"
          >
            Todoist filter
          </a>{" "}
          such as today & p1. One filter at a time.
        </p>
      ) : null}
      {status.isError ? (
        <p role="alert">{readableError(status.error)}</p>
      ) : !status.data ? (
        <p>Loading Todoist…</p>
      ) : !connected ? (
        <ConnectTodoist onClose={onClose} />
      ) : null}
      {projects.isError ? <p role="alert">{readableError(projects.error)}</p> : null}
      {tasks.isError ? (
        <p role="alert">
          {readableError(tasks.error)}{" "}
          <button className="underline" onClick={() => void tasks.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {connected && tasks.isFetching && tasks.isPending ? <p>Loading tasks…</p> : null}
      {scope && tasks.isSuccess && rows.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          No active tasks{scope.project ? " in this project" : ""}.
        </p>
      ) : null}
      <ul className="divide-y divide-border">
        {rows.map((task) => (
          <TaskItem
            key={task.id}
            task={task}
            project={projects.data?.find((p) => p.id === task.project_id)?.name}
            pending={actions.pending}
            onComplete={complete}
            onEdit={onEdit}
          />
        ))}
      </ul>
      {scope && tasks.hasNextPage ? (
        <Button
          disabled={tasks.isFetching}
          onClick={() => void tasks.fetchNextPage({ cancelRefetch: false })}
        >
          {tasks.isFetchingNextPage ? "Loading…" : "Load more"}
        </Button>
      ) : null}
    </Dialog>
  );
}

function TaskItem({
  task,
  project,
  pending,
  onComplete,
  onEdit,
}: {
  task: TodoistTask;
  project?: string;
  pending: boolean;
  onComplete: (task: TodoistTask) => void;
  onEdit: (task: TodoistTask) => void;
}) {
  return (
    <li className="flex items-start gap-3 py-3">
      <IconButton
        label={`Complete ${task.content}`}
        disabled={pending}
        onClick={() => onComplete(task)}
      >
        <CheckIcon className="size-4" />
      </IconButton>
      <div className="min-w-0 flex-1">
        <a
          href={taskUrl(task.id)}
          target="_blank"
          rel="noreferrer"
          className="break-words hover:underline"
        >
          {task.content} <ExternalLinkIcon className="inline size-3 text-muted-foreground" />
        </a>
        <p className="text-xs text-muted-foreground">
          {project}
          {task.due ? ` · ${task.due.string || task.due.date} (${task.due.date})` : ""}
          {task.priority > 1 ? ` · Priority ${5 - task.priority}` : ""}
          {task.labels?.length ? ` · ${task.labels.map((l) => `@${l}`).join(" ")}` : ""}
        </p>
        {task.description ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground line-clamp-3">
            <TaskNotes text={task.description} />
          </p>
        ) : null}
      </div>
      <IconButton label={`Edit ${task.content}`} disabled={pending} onClick={() => onEdit(task)}>
        <PencilIcon className="size-4" />
      </IconButton>
    </li>
  );
}

function TaskNotes({ text }: { text: string }) {
  const matches = [...text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)];
  let offset = 0;
  const parts = matches.flatMap((match) => {
    const prefix = text.slice(offset, match.index);
    offset = match.index + match[0].length;
    return [
      prefix,
      <a
        key={`link-${match.index}-${match[2]}`}
        className="underline"
        href={match[2]}
        target="_blank"
        rel="noreferrer"
      >
        {match[1]}
      </a>,
    ];
  });
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  );
}
