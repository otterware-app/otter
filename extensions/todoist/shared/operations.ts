import type {
  TodoistPage,
  TodoistProject,
  TodoistTaskInput,
  TodoistTaskUpdate,
  TodoistSection,
  TodoistCollaborator,
  TodoistReminder,
  TodoistReminderInput,
} from "@otter/contracts/todoist";

export interface TodoistCalls {
  "todoist:status"(): { connected: boolean };
  "todoist:signIn"(): void;
  "todoist:connect"(params: { token: string }): void;
  "todoist:disconnect"(): void;
  "todoist:projects"(): TodoistProject[];
  "todoist:tasks"(params: { projectId?: string; cursor?: string; filter?: string }): TodoistPage;
  "todoist:create"(params: TodoistTaskInput): void;
  "todoist:update"(params: TodoistTaskUpdate): void;
  "todoist:labels"(): { id: string; name: string }[];
  "todoist:sections"(params: { projectId: string }): TodoistSection[];
  "todoist:collaborators"(params: { projectId: string }): TodoistCollaborator[];
  "todoist:reminders"(params: { id: string }): TodoistReminder[];
  "todoist:addReminder"(params: TodoistReminderInput): void;
  "todoist:deleteReminder"(params: { id: string; requestId: string }): void;
  "todoist:complete"(params: { id: string; requestId: string }): void;
}
