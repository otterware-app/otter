import * as Option from "effect/Option";
import { decodeRow } from "./rows.ts";

import * as Effect from "effect/Effect";
import {
  agentTools,
  runAgentTool,
  type AgentTool,
  type ToolCaller,
} from "@otter/core/extension-kit";

type Description = Pick<AgentTool, "name" | "title" | "description" | "input">;

export const installedCommands: readonly Description[] = [
  {
    name: "ext_list_tools",
    title: "List extension tools",
    description:
      "List this chat's available tools from installed Otter extensions, with input schemas, connections and handles. Use ext_run_tool with a returned handle.",
    input: { type: "object", properties: { offset: { type: "integer", minimum: 0 } } },
  },
  {
    name: "ext_run_tool",
    title: "Use an extension tool",
    description:
      "Run an installed Otter extension tool. Use its handle from ext_list_tools in this chat and supply the parameters from its input schema. Approval happens in Otter.",
    input: {
      type: "object",
      properties: {
        handle: { type: "string" },
        parameters: { type: "object", additionalProperties: true },
      },
      required: ["handle", "parameters"],
    },
  },
];

const installed = (tool: AgentTool) => tool.name.startsWith("ext_");
const describe = ({ name, title, description, input }: AgentTool): Description => ({
  name,
  title,
  description,
  input,
});
const fail = (text: string) => ({ isError: true, text });
const pageSize = 5;

// OpenClaw requires names at companion installation. Keep changing schemas and
// connection names on the device until the owner actually asks to see them.
export const gatewayTools = Effect.fnUntraced(function* (caller: ToolCaller) {
  const available = yield* agentTools(caller);
  return [
    ...available.filter((tool) => !installed(tool)).map(describe),
    ...(available.some(installed) ? installedCommands : []),
  ];
});

const handles = new WeakMap<ToolCaller, WeakMap<AgentTool, string>>();

export const callGatewayTool = Effect.fnUntraced(function* (
  caller: ToolCaller,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  if (!name.startsWith("ext_")) return yield* runAgentTool(caller, name, args, signal);
  if (signal.aborted) return fail("Stopped by the user.");
  const offered = (yield* agentTools(caller)).filter(installed);
  if (name === "ext_list_tools") {
    const { offset = 0 } = args;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
      return fail("Choose a valid offset.");
    const known = handles.get(caller) ?? new WeakMap<AgentTool, string>();
    handles.set(caller, known);
    const tools = offered.slice(offset, offset + pageSize).map((tool) => {
      const handle = known.get(tool) ?? crypto.randomUUID();
      known.set(tool, handle);
      return { ...describe(tool), handle, readOnly: tool.readOnly };
    });
    const next = offset + pageSize < offered.length ? offset + pageSize : undefined;
    return { text: JSON.stringify({ tools, next }), isError: false };
  }
  const { handle, parameters } = args;
  const parsed = decodeRow(parameters);
  if (name !== "ext_run_tool" || typeof handle !== "string" || Option.isNone(parsed))
    return fail("Choose an extension tool and supply its parameters.");
  const tool = offered.find((item) => handles.get(caller)?.get(item) === handle);
  if (!tool) return fail("This tool changed or is unavailable. Check ext_list_tools again.");
  return yield* runAgentTool(caller, tool.name, parsed.value, signal);
});
