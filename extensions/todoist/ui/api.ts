import { clientFor } from "@otter/client/bridge";
import { track } from "@otter/client/usage";
import type {
  TodoistTaskInput,
  TodoistTaskUpdate,
  TodoistReminderInput,
} from "@otter/contracts/todoist";
import type { TodoistCalls } from "../shared/operations.ts";

type ScopedCalls = {
  [K in keyof TodoistCalls]: (
    params: { owner: string | null } & (Parameters<TodoistCalls[K]> extends [infer P]
      ? P
      : unknown),
  ) => ReturnType<TodoistCalls[K]>;
};

const ipc = clientFor<ScopedCalls>();

export const todoistApiFor = (owner: string | null) => ({
  owner,
  todoistStatus: () => ipc("todoist:status", { owner }),
  signInTodoist: () => ipc("todoist:signIn", { owner }),
  connectTodoist: (token: string) => ipc("todoist:connect", { token, owner }),
  disconnectTodoist: () => ipc("todoist:disconnect", { owner }),
  todoistProjects: () => ipc("todoist:projects", { owner }),
  todoistTasks: (projectId?: string, cursor?: string, filter?: string) =>
    ipc("todoist:tasks", { projectId, cursor, filter, owner }),
  createTodoistTask: async (input: TodoistTaskInput) => {
    await ipc("todoist:create", { ...input, owner });
    track("plugin_used", { plugin: "todoist", action: "task_created" });
  },
  updateTodoistTask: (input: TodoistTaskUpdate) => ipc("todoist:update", { ...input, owner }),
  todoistLabels: () => ipc("todoist:labels", { owner }),
  todoistSections: (projectId: string) => ipc("todoist:sections", { projectId, owner }),
  todoistCollaborators: (projectId: string) => ipc("todoist:collaborators", { projectId, owner }),
  todoistReminders: (id: string) => ipc("todoist:reminders", { id, owner }),
  addTodoistReminder: (input: TodoistReminderInput) =>
    ipc("todoist:addReminder", { ...input, owner }),
  deleteTodoistReminder: (id: string, requestId: string) =>
    ipc("todoist:deleteReminder", { id, requestId, owner }),
  completeTodoistTask: (id: string, requestId: string) =>
    ipc("todoist:complete", { id, requestId, owner }),
});
