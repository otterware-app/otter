import { readableError } from "@otter/client/errors";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Textarea } from "@otter/ui/components/textarea";
import { useTodoistApi } from "./session";
import { useTodoistProjects, useTodoistStatus } from "./queries";
import { useTaskActions } from "./task-actions";
import { Choice, ConnectTodoist } from "./task-fields";
import {
  selectProject,
  taskFields,
  taskInput,
  taskLabels,
  type TaskFields,
  type TaskTarget,
} from "./task-model";
import { TaskReminders } from "./task-reminders";

const PRIORITIES = [
  { id: "4", name: "Priority 1 · Urgent" },
  { id: "3", name: "Priority 2 · High" },
  { id: "2", name: "Priority 3 · Medium" },
  { id: "1", name: "Priority 4 · Normal" },
];

export function TaskEditor({
  target,
  current,
  onClose,
  onOpenSettings,
  onSaved,
}: {
  target: TaskTarget;
  current: () => boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onSaved: () => void;
}) {
  const todoistApi = useTodoistApi();
  const status = useTodoistStatus();
  const connected = status.data?.connected === true;
  const [fields, setFields] = useState(() => taskFields(target));
  const { content, description, due, priority, labels } = fields;
  const task = target.kind === "edit" ? target.task : undefined;
  const email = target.kind === "create" ? target.email : undefined;
  const actions = useTaskActions(current);
  const save = () => {
    const input = taskInput(target, fields);
    return actions.submit(
      JSON.stringify(input),
      (requestId, moveRequestId) =>
        "id" in input
          ? todoistApi.updateTodoistTask({ ...input, requestId, moveRequestId })
          : todoistApi.createTodoistTask({ ...input, requestId }),
      onSaved,
    );
  };
  return (
    <Dialog
      open
      title={task ? "Edit Todoist task" : email ? "Add email to Todoist" : "New Todoist task"}
      size="large"
      description={
        email
          ? "A link to this conversation will be included. Only the title, notes and link are sent to Todoist."
          : task
            ? "Update this task in Todoist. Clear the due date to remove its schedule."
            : "Create a task in your Todoist account."
      }
      onOpenChange={(open) => {
        if (!open && !actions.busy()) onClose();
      }}
      confirmLabel={task ? "Save changes" : "Create task"}
      confirmDisabled={!connected || !content.trim() || actions.pending}
      onConfirm={save}
    >
      {status.isError ? (
        <p role="alert">{readableError(status.error)}</p>
      ) : !status.data ? (
        <p>Loading Todoist…</p>
      ) : !connected ? (
        <ConnectTodoist onClose={onOpenSettings} />
      ) : null}
      <fieldset disabled={actions.pending || !connected} className="flex flex-col gap-3">
        <Field label="Title" orientation="vertical">
          <Input
            value={content}
            maxLength={500}
            onChange={(e) => setFields({ ...fields, content: e.target.value })}
            autoFocus
          />
        </Field>
        <Field label="Notes" orientation="vertical">
          <Textarea
            aria-label="Notes"
            className="min-h-24 max-h-60"
            value={description}
            maxLength={12000}
            onChange={(e) => setFields({ ...fields, description: e.target.value })}
          />
        </Field>
        <ProjectFields
          fields={fields}
          setFields={setFields}
          editing={!!task}
          connected={connected}
        />
        <Labels
          labels={labels}
          enabled={connected}
          setLabels={(labels) => setFields({ ...fields, labels })}
        />
        <Field label="Due date" orientation="vertical">
          <Input
            value={due}
            maxLength={200}
            onChange={(e) => setFields({ ...fields, due: e.target.value })}
            placeholder="e.g. tomorrow at 3pm or every Monday"
          />
        </Field>
        <Field label="Priority" orientation="vertical">
          <Choice
            label="Priority"
            value={priority}
            options={PRIORITIES}
            onChange={(priority) => setFields({ ...fields, priority })}
          />
        </Field>
      </fieldset>
      {task ? (
        connected ? (
          <TaskReminders taskId={task.id} actions={actions} />
        ) : null
      ) : (
        <p className="text-xs text-muted-foreground">
          After creating a task, open Edit to add reminders.
        </p>
      )}
    </Dialog>
  );
}

function ProjectFields({
  fields,
  setFields,
  editing,
  connected,
}: {
  fields: TaskFields;
  setFields: (fields: TaskFields) => void;
  editing: boolean;
  connected: boolean;
}) {
  const todoistApi = useTodoistApi();
  const { project, section, assignee } = fields;
  const projects = useTodoistProjects(connected);
  const sections = useQuery({
    queryKey: ["todoist", "sections", project, todoistApi.owner],
    queryFn: () => todoistApi.todoistSections(project),
    enabled: connected && !!project,
  });
  const collaborators = useQuery({
    queryKey: ["todoist", "collaborators", project, todoistApi.owner],
    queryFn: () => todoistApi.todoistCollaborators(project),
    enabled: connected && !!project,
  });
  return (
    <>
      <Field label="Project" orientation="vertical">
        <Choice
          label="Todoist project"
          value={project}
          empty={editing ? undefined : "Inbox (default)"}
          options={projects.data ?? []}
          onChange={(project) => setFields(selectProject(fields, project))}
        />
      </Field>
      {projects.isLoading ? <p className="text-muted-foreground">Loading projects…</p> : null}
      {projects.isError ? (
        <p role="alert">
          {readableError(projects.error)}{" "}
          <button type="button" className="underline" onClick={() => void projects.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {project ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Section" orientation="vertical">
            <Choice
              label="Section"
              value={section}
              onChange={(section) => setFields({ ...fields, section })}
              empty="No section"
              options={sections.data ?? []}
            />
          </Field>
          <Field label="Assignee" orientation="vertical">
            <Choice
              label="Assignee"
              value={assignee}
              onChange={(assignee) => setFields({ ...fields, assignee })}
              empty="Unassigned"
              options={(collaborators.data ?? []).map((c) => ({
                id: c.id,
                name: c.name || c.email,
              }))}
            />
          </Field>
          {sections.isError || collaborators.isError ? (
            <p role="alert">{readableError(sections.error || collaborators.error)}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Labels({
  labels,
  enabled,
  setLabels,
}: {
  labels: string;
  enabled: boolean;
  setLabels: (labels: string) => void;
}) {
  const todoistApi = useTodoistApi();
  const labelOptions = useQuery({
    queryKey: ["todoist", "labels", todoistApi.owner],
    queryFn: todoistApi.todoistLabels,
    enabled,
  });
  const selected = taskLabels(labels);
  return (
    <Field label="Labels" orientation="vertical">
      <Input
        value={labels}
        onChange={(e) => setLabels(e.target.value)}
        placeholder="Separate labels with commas"
      />
      <div className="flex flex-wrap gap-2">
        {labelOptions.data
          ?.filter((l) => !selected.has(l.name))
          .map((l) => (
            <button
              key={l.id}
              type="button"
              className="rounded bg-muted px-2 py-1 text-xs"
              onClick={() => setLabels(labels ? `${labels}, ${l.name}` : l.name)}
            >
              + {l.name}
            </button>
          ))}
      </div>
      {labelOptions.isError ? <p role="alert">{readableError(labelOptions.error)}</p> : null}
    </Field>
  );
}
