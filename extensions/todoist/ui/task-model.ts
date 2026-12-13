import type { TodoistTask, TodoistTaskInput, TodoistTaskUpdate } from "@otter/contracts/todoist";

export type EmailTask = { accountId: string; messageId: string; subject: string };
export type TaskTarget =
  | { kind: "create"; email?: EmailTask }
  | { kind: "edit"; task: TodoistTask };

const dueText = (task?: TodoistTask) => task?.due?.string || task?.due?.date || "";

export function taskFields(target: TaskTarget) {
  const task = target.kind === "edit" ? target.task : undefined;
  const email = target.kind === "create" ? target.email : undefined;
  return {
    content: task?.content ?? email?.subject.slice(0, 500) ?? "",
    description: task?.description ?? "",
    project: task?.project_id ?? "",
    section: task?.section_id ?? "",
    assignee: task?.responsible_uid ?? "",
    labels: (task?.labels ?? []).join(", "),
    due: dueText(task),
    priority: String(task?.priority ?? 1),
  };
}
export type TaskFields = ReturnType<typeof taskFields>;

export function selectProject(fields: TaskFields, project: string) {
  return project === fields.project ? fields : { ...fields, project, section: "", assignee: "" };
}

export const taskLabels = (labels: string) =>
  new Set(
    labels
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean),
  );

type TaskInput =
  | Omit<TodoistTaskInput, "requestId">
  | Omit<TodoistTaskUpdate, "requestId" | "moveRequestId">;
export function taskInput(target: TaskTarget, fields: TaskFields): TaskInput {
  const { content, description, project, section, assignee, labels, due, priority } = fields;
  const common = {
    content: content.trim(),
    description,
    assigneeId: assignee || null,
    labels: [...taskLabels(labels)],
    priority: Number(priority),
  };
  if (target.kind === "create") {
    const { email } = target;
    return {
      ...common,
      projectId: project || undefined,
      sectionId: section || undefined,
      due: due.trim(),
      email: email ? { accountId: email.accountId, messageId: email.messageId } : undefined,
    };
  }
  const { task } = target;
  // A redundant move can detach a subtask. Rewriting a recurring due date may reschedule it.
  const move = project !== task.project_id || section !== (task.section_id ?? "");
  return {
    ...common,
    id: task.id,
    ...(move ? { projectId: project, sectionId: section || null } : {}),
    ...(due.trim() !== dueText(task).trim() ? { due: due.trim() } : {}),
  };
}

export function taskScope(view: string, project: string, appliedFilter: string) {
  if (view === "all") return { project: project || undefined, filter: undefined };
  const filter =
    view === "today" ? "today | overdue" : view === "upcoming" ? "7 days" : appliedFilter.trim();
  return filter ? { project: undefined, filter } : null;
}
