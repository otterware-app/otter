import type { TodoistPage, TodoistTask } from "@otter/contracts/todoist";
import { QueryClient, QueryObserver, type InfiniteData } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { followTodoist } from "./queries";

const listeners = new Map<string, (event?: unknown) => void>();
vi.mock("@otter/client/bridge", () => ({
  listen: (name: string, handler: (event?: unknown) => void) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));
vi.mock("./api", () => ({ todoistApi: { todoistStatus: vi.fn() } }));

const task: TodoistTask = {
  id: "one",
  content: "test",
  description: "",
  project_id: "work",
  priority: 2,
  due: null,
};
const key = ["todoist", "tasks", { project: "work" }];
const other = ["todoist", "tasks", { filter: "today" }];

it("removes a completed task from all cached views and retains pagination", () => {
  const client = new QueryClient();
  const stop = followTodoist(client, vi.fn());
  const first = { results: [{ ...task, id: "other" }], next_cursor: "next" };
  const pages: InfiniteData<TodoistPage> = {
    pages: [first, { results: [task], next_cursor: null }],
    pageParams: [undefined, "next"],
  };
  client.setQueryData(key, pages);
  client.setQueryData(other, pages);
  listeners.get("todoist:tasksChanged")!({ completedId: task.id });
  for (const query of [key, other]) {
    const after = client.getQueryData<InfiniteData<TodoistPage>>(query)!;
    expect(after.pageParams).toEqual(pages.pageParams);
    expect(after.pages[0]).toBe(first);
    expect(after.pages[1]?.results).toEqual([]);
  }
  stop();
  expect(listeners.size).toBe(0);
  client.clear();
});

it("drops active task, project and reminder queries without replaying them under a new account", async () => {
  const client = new QueryClient();
  const close = vi.fn();
  const stop = followTodoist(client, close);
  client.setQueryData(key, "prior");
  client.setQueryData(["todoist", "projects"], "prior");
  client.setQueryData(["todoist", "reminders", "task"], "prior");
  client.setQueryData(["other"], "unrelated");
  const fetch = vi.fn(async () => "stale");
  const unsubscribe = new QueryObserver(client, {
    queryKey: key,
    queryFn: fetch,
    staleTime: Infinity,
  }).subscribe(() => {});
  listeners.get("todoist:changed")!();
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(client.getQueriesData({ queryKey: ["todoist"] })).toEqual([]);
  expect(client.getQueryData(["other"])).toBe("unrelated");
  unsubscribe();
  stop();
  client.clear();
});
