import type { Calls } from "@otter/contracts/rpc/schema";
import type { Todoist } from "@otter/contracts/rpc/services";

export type TodoistCalls = Calls<typeof Todoist>;
