import type { TodoistTask } from "@otter/contracts/todoist";
import { expect, it } from "vite-plus/test";
import { selectProject, taskFields, taskInput, taskScope } from "./task-model";

const task: TodoistTask = {
  id: "task",
  content: "Call back",
  description: "Remember notes",
  project_id: "project",
  section_id: "section",
  responsible_uid: "person",
  labels: ["hello", "there"],
  priority: 2,
  due: { date: "2027-01-01", string: "every Friday", is_recurring: true },
};
const target = { kind: "edit", task } as const;

it("preserves recurring dates and subtask placement when only notes or labels change", () => {
  const fields = taskFields(target);
  expect(selectProject(fields, "project")).toBe(fields);
  expect(
    taskInput(target, { ...fields, labels: "hello, , there, hello  ", description: "New note" }),
  ).toEqual({
    id: task.id,
    content: task.content,
    description: "New note",
    priority: 2,
    labels: ["hello", "there"],
    assigneeId: "person",
  });
});

it("clears project-specific fields on move and distinguishes clearing a due date from leaving it alone", () => {
  const fields = selectProject(taskFields(target), "other");
  expect(taskInput(target, { ...fields, due: "  " })).toMatchObject({
    projectId: "other",
    sectionId: null,
    assigneeId: null,
    due: "",
  });
});

it("keeps the original subject out of an edited email title and sends only the selected mail ids", () => {
  const source = {
    kind: "create",
    email: { accountId: "account", messageId: "message", subject: "x".repeat(900) },
  } as const;
  const fields = taskFields(source);
  expect(fields.content.length).toBe(500);
  expect(taskInput(source, { ...fields, content: "  new title " })).toMatchObject({
    email: { accountId: "account", messageId: "message" },
    content: "new title",
  });
  expect(JSON.stringify(taskInput(source, fields))).not.toContain("subject");
});

it("an unapplied filter never reuses the all-tasks result and other views ignore the selected project", () => {
  expect(taskScope("filter", "project", "  ")).toBeNull();
  expect(taskScope("all", "", "")).not.toBeNull();
  expect(taskScope("all", "project", "x")).toEqual({ project: "project" });
  expect(taskScope("filter", "project", " p1 ")).toEqual({ filter: "p1" });
  expect(taskScope("today", "project", "x")).toEqual({ filter: "today | overdue" });
  expect(taskScope("upcoming", "project", "x")).toEqual({ filter: "7 days" });
});
