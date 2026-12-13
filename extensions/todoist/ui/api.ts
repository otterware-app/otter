import { clientFor } from "@otter/client/bridge";
import { track } from "@otter/client/usage";
import type {
  TodoistTaskInput,
  TodoistTaskUpdate,
  TodoistReminderInput,
} from "@otter/contracts/todoist";
import type { TodoistCalls } from "../shared/operations.ts";

const ipc = clientFor<TodoistCalls>();

export const todoistApi = {
  todoistStatus: () => ipc("todoist:status"),
  signInTodoist: () => ipc("todoist:signIn"),
  connectTodoist: (token: string) => ipc("todoist:connect", { token }),
  disconnectTodoist: () => ipc("todoist:disconnect"),
  todoistProjects: () => ipc("todoist:projects"),
  todoistTasks: (projectId?: string, cursor?: string, filter?: string) =>
    ipc("todoist:tasks", { projectId, cursor, filter }),
  createTodoistTask: async (input: TodoistTaskInput) => {
    await ipc("todoist:create", { ...input });
    track("plugin_used", { plugin: "todoist", action: "task_created" });
  },
  updateTodoistTask: (input: TodoistTaskUpdate) => ipc("todoist:update", { ...input }),
  todoistLabels: () => ipc("todoist:labels"),
  todoistSections: (projectId: string) => ipc("todoist:sections", { projectId }),
  todoistCollaborators: (projectId: string) => ipc("todoist:collaborators", { projectId }),
  todoistReminders: (id: string) => ipc("todoist:reminders", { id }),
  addTodoistReminder: (input: TodoistReminderInput) => ipc("todoist:addReminder", { ...input }),
  deleteTodoistReminder: (id: string, requestId: string) =>
    ipc("todoist:deleteReminder", { id, requestId }),
  completeTodoistTask: (id: string, requestId: string) =>
    ipc("todoist:complete", { id, requestId }),
};
