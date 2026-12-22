import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { captureAccount } from "@otter/runtime/account-copy";
import { backendCache } from "@otter/runtime/cache";
import { asError, evaluate } from "@otter/runtime/effects";
import { serialBy } from "@otter/runtime/serial";
import { logger } from "@otter/runtime/logger";
import { turnChat } from "../turn-chats.ts";
import { confirm } from "./approvals.ts";
import { contributedTools, reserveToolNames } from "@otter/runtime/tools";
import { listConnectionsTool } from "./connections.ts";
import { themeTools } from "./themes.ts";
import type { AgentTool, ToolArgs, ToolCaller } from "@otter/runtime/tools";

export { answerToolApproval, cancelToolApprovals } from "./approvals.ts";
export type { AgentTool, ToolCaller, ToolFiles } from "@otter/runtime/tools";

const TOOLS = [listConnectionsTool, ...themeTools];
reserveToolNames(TOOLS.map((t) => t.name));

export const OTTER_TOOLS_SERVER = "otter";

/** Asked for as an agent streams, outside an Effect. The database answers at once. */
export function toolTitle(name: string): string | undefined {
  return [...TOOLS, ...Effect.runSync(contributedTools)].find((t) => t.name === name)?.title;
}

export const hostsTools = Effect.map(contributedTools, (tools) => tools.length > 0);

/** The tools a caller can use: attachments need files on the device, and its access may leave out changes. */
export const agentTools = (caller: ToolCaller) =>
  Effect.map(contributedTools, (contributed): AgentTool[] => {
    const access = caller.access?.() ?? "full-access";
    return [...TOOLS, ...contributed, ...(caller.tools ?? [])].filter(
      (t) =>
        (!t.needsFiles || caller.files) &&
        (t.readOnly || access === "full-access" || (access === "safe" && !t.permanent)),
    );
  });

/** What a tool answers: text, or a picture (a browser tab's). */
export type ToolResult = {
  text: string;
  image?: { image: string; mimeType: string };
  isError: boolean;
};

const isImage = (value: unknown): value is { image: string; mimeType: string } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { image?: unknown }).image === "string" &&
  typeof (value as { mimeType?: unknown }).mimeType === "string";

const changes = backendCache(() => serialBy<ToolCaller>());

/** Reads can overlap. Changes wait for preceding writes and any approval they requested. */
export function runAgentTool(
  caller: ToolCaller,
  name: string,
  args: ToolArgs,
  signal?: AbortSignal,
): Effect.Effect<ToolResult, Error> {
  const turn = caller.turn();
  const current = captureAccount();
  return Effect.flatMap(agentTools(caller), (tools) => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) return Effect.succeed({ text: `No tool "${name}".`, isError: true });
    const action = run(tool, caller, args, turn, current, signal);
    return tool.readOnly ? action : Effect.uninterruptible(changes()(caller, action));
  });
}

const run = Effect.fn("Agents.tool")(function* (
  tool: AgentTool,
  caller: ToolCaller,
  args: ToolArgs,
  turn: ReturnType<ToolCaller["turn"]>,
  current: () => boolean,
  signal?: AbortSignal,
) {
  if (!current() || signal?.aborted || (turn && turn.requestId !== caller.turn()?.requestId))
    return { text: "Stopped by the user.", isError: true };
  const name = tool.name;
  const checkAccess = Effect.flatMap(agentTools(caller), (tools) =>
    tools.includes(tool)
      ? Effect.void
      : Effect.fail(new Error("This tool is no longer available.")),
  );
  logger.info("agent", "tool", { tool: name });
  const outcome = yield* Effect.exit(
    Effect.gen(function* () {
      yield* checkAccess;
      const approval = yield* evaluate(() =>
        typeof tool.approval === "function" ? tool.approval(args) : tool.approval,
      );
      return yield* tool.run(args, {
        caller,
        chatId: turnChat(turn?.requestId),
        confirm: (detail) =>
          confirm(
            { name, title: tool.title, approval },
            caller,
            detail,
            turn,
            current,
            checkAccess,
            signal,
          ),
        changed: (change) => {
          if (turn && current()) turn.emit({ requestId: turn.requestId, type: "change", change });
        },
      });
    }).pipe(
      Effect.flatMap((result) =>
        evaluate(() => {
          if (isImage(result)) return { text: "", image: result, isError: false };
          const text = typeof result === "string" ? result : JSON.stringify(result ?? { ok: true });
          return { text, isError: false };
        }),
      ),
    ),
  );
  if (!current()) return { text: "The Otter account changed.", isError: true };
  if (outcome._tag === "Success") return outcome.value;
  const message = asError(Cause.squash(outcome.cause)).message;
  logger.info("agent", "tool failed", { tool: name });
  return { text: message, isError: true };
});
