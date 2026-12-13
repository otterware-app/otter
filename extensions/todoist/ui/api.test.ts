import { expect, it, vi } from "vite-plus/test";
import { todoistApiFor } from "./api";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@otter/client/bridge", () => ({ clientFor: () => invoke }));
vi.mock("@otter/client/usage", () => ({ track: vi.fn() }));

it("binds task edits and pending authentication to the initiating account copy", async () => {
  const first = todoistApiFor("first");
  const second = todoistApiFor("second");
  await second.todoistStatus();
  await first.signInTodoist();
  await first.connectTodoist("demo");
  const reminder = { itemId: "task", due: "Friday", requestId: "request", owner: "second" };
  await first.addTodoistReminder(reminder);
  await first.disconnectTodoist();
  expect(invoke.mock.calls).toEqual([
    ["todoist:status", { owner: "second" }],
    ["todoist:signIn", { owner: "first" }],
    ["todoist:connect", { owner: "first", token: "demo" }],
    ["todoist:addReminder", { ...reminder, owner: "first" }],
    ["todoist:disconnect", { owner: "first" }],
  ]);
});

it("identifies local-only requests even if they arrive after someone signs in", async () => {
  await todoistApiFor(null).completeTodoistTask("task", "request");
  expect(invoke).toHaveBeenLastCalledWith("todoist:complete", {
    id: "task",
    requestId: "request",
    owner: null,
  });
});
