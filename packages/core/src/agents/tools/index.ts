import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { captureAccount } from "../../runtime/account-copy.ts";
import { backendCache } from "../../runtime/cache.ts";
import { asError, evaluate } from "../../runtime/effects.ts";
import { serialBy } from "../../runtime/serial.ts";
import { logger } from "../../runtime/logger.ts";
import { isUserModuleEnabled, runs } from "../../runtime/modules.ts";
import { confirm } from "./approvals.ts";
import { browserTools, hasBrowser } from "./browser.ts";
import { calendarTools } from "./calendar.ts";
import { contributedTools, reserveToolNames } from "./contributed.ts";
import { mailTools } from "./mail.ts";
import { themeTools } from "./themes.ts";
import type { AgentTool, ToolArgs, ToolCaller } from "./tool.ts";

export { answerToolApproval, cancelToolApprovals } from "./approvals.ts";
export type { AgentTool, ToolCaller, ToolFiles } from "./tool.ts";

const TOOLS: AgentTool[] = [...mailTools, ...calendarTools, ...themeTools, ...browserTools];

reserveToolNames(TOOLS.map((t) => t.name));

export const OTTER_TOOLS_SERVER = "otter";

/** Every tool's name of Otter's own, whichever this app has: what a gateway plugin declares it may lend. */
export const agentToolNames = (): string[] => TOOLS.map((t) => t.name);

export function toolTitle(name: string): string | undefined {
  return [...TOOLS, ...contributedTools()].find((t) => t.name === name)?.title;
}

const hasMail = () => runs("mail") && isUserModuleEnabled("mail");
const hasCalendar = () => runs("calendar") && isUserModuleEnabled("calendar");
const hasBrowserModule = () => hasBrowser() && isUserModuleEnabled("browser");

/** Mail's tools (views are mail's too) and the calendar's go with their modules, as the user has them on; the browser's with an app that has one. */
function available(tool: AgentTool): boolean {
  if (themeTools.includes(tool)) return true;
  if (calendarTools.includes(tool)) return hasCalendar();
  if (browserTools.includes(tool)) return hasBrowserModule();
  return hasMail();
}

/** This device has tools to lend an agent elsewhere (an OpenClaw gateway's): mail, calendars or a browser. */
export function hostsTools(): boolean {
  return hasMail() || hasCalendar() || hasBrowserModule();
}

/** The tools a caller can use: attachments need files on the device, and its access may leave out changes. */
export function agentTools(caller: ToolCaller): AgentTool[] {
  const access = caller.access?.() ?? "full-access";
  return [...TOOLS.filter(available), ...contributedTools(), ...(caller.tools ?? [])].filter(
    (t) =>
      (!t.needsFiles || caller.files) &&
      (t.readOnly || access === "full-access" || (access === "safe" && !t.permanent)),
  );
}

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
): Promise<ToolResult> {
  const tool = agentTools(caller).find((t) => t.name === name);
  if (!tool) return Promise.resolve({ text: `No tool "${name}".`, isError: true });
  const action = run(tool, caller, args, caller.turn(), captureAccount(), signal);
  return Effect.runPromise(tool.readOnly ? action : changes()(caller, action));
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
  logger.info("agent", "tool", { tool: name });
  const outcome = yield* Effect.exit(
    Effect.suspend(() =>
      tool.run(args, {
        caller,
        confirm: (detail) => confirm(tool, caller, detail, turn, current, signal),
        changed: (change) => {
          if (turn && current()) turn.emit({ requestId: turn.requestId, type: "change", change });
        },
      }),
    ).pipe(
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
