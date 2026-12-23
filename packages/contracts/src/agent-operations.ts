import type { Operations } from "./rpc/schema.ts";
import type { Agents, Chats } from "./rpc/agents.ts";
export type ChatDevice = { id: string; name: string };
export type ChatOperations = Operations<typeof Chats>;

export type AgentOperations = Operations<typeof Agents>;
