import { catalogTools } from "./catalog/operations.ts";
import { toolChanges } from "./observers.ts";
import { backendCache } from "./cache.ts";
import type { Activation } from "./ipc.ts";
import type { ChatChange } from "@otter/contracts";
import type { AgentAccess } from "@otter/contracts/agent-tokens";
import type { Emit, RuntimeMode } from "@otter/contracts/agent-model";
import * as Effect from "effect/Effect";

export type ToolFiles = {
  save(name: string, bytes: Uint8Array): Effect.Effect<string, Error>;
  read(path: string): Effect.Effect<{ name: string; bytes: Uint8Array }, Error>;
};

export type ToolCaller = {
  /** The chat's runtime mode now: full access makes changes without asking. */
  mode(): RuntimeMode | Effect.Effect<RuntimeMode, Error>;
  turn(): { requestId: string; emit: Emit } | null;
  access?(): AgentAccess;
  files?: ToolFiles;
  /** The agent's own tools beside Otter's (OpenClaw's automations). */
  tools?: AgentTool[];
};

export type ToolContext = {
  caller: ToolCaller;
  chatId?: string;
  changed?(change: ChatChange): void;
  /**
   * Asks the user before a change (unless the chat has full access or they
   * allowed this tool for the chat); throws when they decline. `detail` is
   * exactly what will happen, shown verbatim.
   */
  confirm(detail: string): Effect.Effect<void, Error>;
};

export type ToolArgs = Record<string, unknown>;

export type AgentTool = {
  name: string;
  title: string;
  description: string;
  input: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** Only reads. Anything else confirms before changing a mailbox. */
  readOnly?: boolean;
  /** Tools allowed together for a chat: allowing one allows them all (the browser's). */
  approval?: string | ((args: ToolArgs) => string);
  /** Can't be undone: it sends something to someone, or deletes for good. Not "safe". */
  permanent?: boolean;
  /** Needs files on this device (attachments). */
  needsFiles?: boolean;
  run(args: ToolArgs, ctx: ToolContext): Effect.Effect<unknown, Error>;
};

const contributed = backendCache(() => new Map<string, () => AgentTool | undefined>());

export const contributedTools = Effect.map(catalogTools, (catalog): AgentTool[] => [
  ...Array.from(contributed().values(), (get) => get()).filter((tool) => tool !== undefined),
  ...catalog,
]);

/** Otter's own tools' names (index.ts): an extension can't take one. */
const reserved = new Set<string>();

export function reserveToolNames(names: readonly string[]): void {
  for (const name of names) reserved.add(name);
}

/** Reserve disabled names too. A new activation invalidates every pending approval. */
export function registerAgentTools(
  tools: readonly AgentTool[],
  on: () => boolean,
  activation?: Activation,
): () => void {
  const registry = contributed();
  const taken = new Set([...reserved, ...registry.keys()]);
  for (const tool of tools) {
    if (tool.name.startsWith("ext_") || taken.has(tool.name))
      throw new Error(`The tool ${tool.name} is already registered.`);
    taken.add(tool.name);
  }
  for (const tool of tools) {
    let token = activation?.();
    let current = tool;
    registry.set(tool.name, () => {
      if (!on()) return;
      if (activation) {
        const next = activation();
        if (!next) return;
        if (next !== token) {
          token = next;
          current = { ...tool };
        }
      }
      return current;
    });
  }
  return () => {
    for (const tool of tools) registry.delete(tool.name);
    toolChanges.notify();
  };
}
