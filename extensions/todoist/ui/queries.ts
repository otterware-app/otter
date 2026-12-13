import { listen } from "@otter/client/bridge";
import type { TodoistPage } from "@otter/contracts/todoist";
import {
  useInfiniteQuery,
  useQuery,
  type QueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { todoistApi } from "./api";
import type { taskScope } from "./task-model";

export const todoistStatus = { queryKey: ["todoist", "status"], queryFn: todoistApi.todoistStatus };
const taskList = { queryKey: ["todoist", "tasks"] };
export function useTodoistStatus() {
  return useQuery(todoistStatus);
}

export function useTodoistProjects(enabled: boolean) {
  return useQuery({
    queryKey: ["todoist", "projects"],
    queryFn: todoistApi.todoistProjects,
    enabled,
    retry: false,
  });
}

export function useTasks(scope: ReturnType<typeof taskScope>) {
  return useInfiniteQuery({
    queryKey: [...taskList.queryKey, scope],
    queryFn: ({ pageParam }) => todoistApi.todoistTasks(scope?.project, pageParam, scope?.filter),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: scope !== null,
    retry: false,
  });
}

export function removeCompleted(data: InfiniteData<TodoistPage> | undefined, id: string) {
  if (!data) return;
  const pages = data.pages.map((page) => {
    const results = page.results.filter((task) => task.id !== id);
    return results.length === page.results.length ? page : { ...page, results };
  });
  return { ...data, pages };
}

export function followTodoist(client: QueryClient, close: () => void) {
  const forgetTasks = () =>
    client.removeQueries({
      queryKey: ["todoist"],
      predicate: (query) => query.queryKey[1] !== "status",
    });
  const offConnection = listen("todoist:changed", () => {
    close();
    forgetTasks();
    void client.resetQueries({ queryKey: todoistStatus.queryKey });
  });
  const offTasks = listen("todoist:tasksChanged", (payload) => {
    if (payload)
      client.setQueriesData<InfiniteData<TodoistPage>>(taskList, (data) =>
        removeCompleted(data, payload.completedId),
      );
    void client.invalidateQueries(taskList);
  });
  return () => {
    offConnection();
    offTasks();
    forgetTasks();
  };
}
