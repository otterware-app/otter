import { catalogTools, catalogToolTitle } from "./catalog/operations.ts";
import { toolChanges } from "./observers.ts";
import { backendState } from "./scope.ts";
import type { Activation } from "./operations.ts";
import type { ChatChange } from "@otter/contracts";
import type { AgentAccess } from "@otter/contracts/agent-tokens";
import type { Emit, RuntimeMode } from "@otter/contracts/agent-model";
import * as Effect from "effect/Effect";

export type ToolFiles = {
  save(name: string, bytes: Uint8Array): Effect.Effect<string, Error>;
  read(path: string): Effect.Effect<{ name: string; bytes: Uint8Array }, Error>;
};

export type ToolCaller = {
  mode(): RuntimeMode | Effect.Effect<RuntimeMode, Error>;
  turn(): { requestId: string; emit: Emit } | null;
  access?(): AgentAccess;
  files?: ToolFiles;
  tools?: AgentTool[];
};

export type ToolContext = {
  caller: ToolCaller;
  chatId?: string;
  changed?(change: ChatChange): void;
  confirm(detail: string): Effect.Effect<void, Error>;
};

export type ToolArgs = Record<string, unknown>;

export type AgentTool = {
  name: string;
  title: string;
  description: string;
  input: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  readOnly?: boolean;
  approval?: string | ((args: ToolArgs) => string);
  permanent?: boolean;
  needsFiles?: boolean;
  run(args: ToolArgs, ctx: ToolContext): Effect.Effect<unknown, Error>;
};

const contributed = backendState(() => new Map<string, () => AgentTool | undefined>());

export const contributedTools = Effect.map(catalogTools, (catalog): AgentTool[] => [
  ...Array.from(contributed.current().values(), (get) => get()).filter(
    (tool) => tool !== undefined,
  ),
  ...catalog,
]);

export const contributedToolTitle = (name: string) =>
  contributed.current().get(name)?.()?.title ?? catalogToolTitle(name);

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
  const registry = contributed.current();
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
