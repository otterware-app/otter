import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { OTTER_TOOLS_SERVER, toolTitle } from "./tools/index.ts";
import type { ToolStep } from "@otter/contracts/agent-provider";

const jsonValue: S.Codec<S.Json> = S.suspend(() =>
  S.Union([
    S.Null,
    S.Boolean,
    S.Finite,
    S.String,
    S.Array(jsonValue),
    S.Record(recordKey, jsonValue),
  ]),
);
const readJson = S.decodeUnknownSync(jsonValue);
const DETAIL_CHARS = 2_000;

export const TOOL_OUTPUT_CHARS = 4_000;

export function sentence(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-\s]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

function titled(name: string): string {
  return sentence(name).replace(/\b\w/g, (c) => c.toUpperCase());
}

const basename = (path: string) => path.replace(/\/+$/, "").split("/").pop() || path;

function oneLine(text: string, max = 80): string {
  const line = text.trim().split("\n")[0];
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function argsDetail(args: unknown): string | undefined {
  if (args === undefined || args === null || args === "") return undefined;
  let value: unknown = args;
  if (typeof args === "string") {
    try {
      value = readJson(JSON.parse(args));
    } catch {
      return args.slice(0, DETAIL_CHARS);
    }
  }
  const isEmpty = value === null || (typeof value === "object" && Object.keys(value).length === 0);
  if (isEmpty) return undefined;
  return JSON.stringify(value).slice(0, DETAIL_CHARS);
}

const skillOf = (path: string) => path.match(/\/skills\/([^/]+)\/SKILL\.md$/i)?.[1];

export function commandStep(command: string): ToolStep {
  const skill = command.match(/\/skills\/([^/\s'"]+)\/SKILL\.md/i)?.[1];
  if (skill && /^\s*(cat|sed|head|less|bat|nl)\b/.test(command))
    return { kind: "skill", title: `Read ${titled(skill)} skill`, detail: command };
  return { kind: "command", title: `Ran ${oneLine(command)}`, detail: command };
}

export function readStep(path: string): ToolStep {
  const skill = skillOf(path);
  if (skill) return { kind: "skill", title: `Read ${titled(skill)} skill`, detail: path };
  return { kind: "read", title: `Read ${basename(path)}`, detail: path };
}

export function editStep(paths: string[]): ToolStep {
  return {
    kind: "edit",
    title: paths.length === 1 ? `Edited ${basename(paths[0])}` : `Edited ${paths.length} files`,
    detail: paths.join("\n"),
  };
}

function searchStep(pattern: string): ToolStep {
  return { kind: "search", title: `Searched for ${oneLine(pattern, 60)}`, detail: pattern };
}

function webSearchStep(query: string): ToolStep {
  return { kind: "web", title: "Searched the web", ...(query ? { detail: query } : {}) };
}

function fetchStep(url: string): ToolStep {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // not a URL: show it as it is
  }
  return { kind: "web", title: `Read ${host}`, detail: url };
}

function skillStep(name: string): ToolStep {
  return { kind: "skill", title: `Used ${titled(name)} skill` };
}

export function mcpStep(server: string, tool: string, args: unknown): ToolStep {
  // Agents set up before the rename to Otter, and their transcripts, call it otter-mail.
  const ours = [OTTER_TOOLS_SERVER, "otter-mail"].includes(server.replace(/_/g, "-"));
  return {
    kind: "tool",
    title: (ours && toolTitle(tool)) || sentence(tool),
    source: ours ? "Otter" : titled(server),
    ...withDetail(argsDetail(args)),
  };
}

const withDetail = (detail: string | undefined) => (detail ? { detail } : {});

function genericStep(name: string, args: unknown): ToolStep {
  return { kind: "tool", title: sentence(name), ...withDetail(argsDetail(args)) };
}

export function claudeStep(name: string, input: Record<string, unknown>): ToolStep | null {
  const text = textFieldsOf(input);
  switch (name) {
    case "Bash":
      return commandStep(text("command"));
    case "Read":
      return readStep(text("file_path"));
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return editStep([text("file_path") || text("notebook_path")]);
    case "Grep":
    case "Glob":
      return searchStep(text("pattern"));
    case "WebSearch":
      return webSearchStep(text("query"));
    case "WebFetch":
      return fetchStep(text("url"));
    case "Skill":
      return skillStep(text("skill") || text("command"));
    case "Task":
    case "Agent":
      return { kind: "tool", title: "Ran a subagent", ...withDetail(text("description")) };
    case "TodoWrite":
      return { kind: "tool", title: "Updated the plan" };
    case "ToolSearch":
      return null;
  }
  const mcp = name.match(/^mcp__(.+?)__(.+)$/);
  return mcp ? mcpStep(mcp[1], mcp[2], input) : genericStep(name, input);
}

const actionField = S.UndefinedOr(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const field = S.optional(actionField);
const commandActions = S.Array(
  S.Struct({ type: field, command: field, path: field, query: field }).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some({}))),
  ),
).pipe(S.catchDecoding(() => Effect.succeed(Option.some([]))));
const fileChanges = S.Array(
  S.Struct({ path: field }).pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
).pipe(S.catchDecoding(() => Effect.succeed(Option.some([]))));
const readActions = S.decodeUnknownSync(commandActions);
const readChanges = S.decodeUnknownSync(fileChanges);
const readPath = S.decodeUnknownSync(actionField);
const argsRecord = S.Record(recordKey, S.Unknown);
const readArgs = S.decodeUnknownSync(argsRecord);
const wrappedCall = S.Struct({ id: S.String, args: S.optional(S.Unknown) });
const readCall = S.decodeUnknownOption(wrappedCall);

type CodexItem = { type?: string } & Record<string, unknown>;

export function codexStep(item: CodexItem): ToolStep | null {
  switch (item.type) {
    case "commandExecution": {
      const actions = readActions(item.commandActions);
      const [action] = actions;
      if (actions.length === 1 && action.type === "read" && action.path)
        return readStep(action.path);
      if (actions.length === 1 && action.type === "search" && action.query)
        return searchStep(action.query);
      const command = action?.command ?? String(item.command ?? "command");
      return commandStep(command.replace(/^\/bin\/\w+ -l?c '(.*)'$/s, "$1"));
    }
    case "mcpToolCall":
      return mcpStep(String(item.server), String(item.tool), item.arguments);
    case "dynamicToolCall":
      return genericStep(String(item.tool ?? "tool"), item.arguments);
    case "webSearch":
      return webSearchStep(String(item.query ?? ""));
    case "fileChange":
      return editStep(
        readChanges(item.changes)
          .map((c) => c.path ?? "")
          .filter(Boolean),
      );
    case "imageView":
      return {
        kind: "read",
        title: "Viewed an image",
        ...withDetail(readPath(item.path)),
      };
    default:
      return null;
  }
}

type TextField = (key: string) => string;

const textFieldsOf =
  (input: unknown): TextField =>
  (key) => {
    const value = input && typeof input === "object" ? Reflect.get(input, key) : undefined;
    return typeof value === "string" ? value : "";
  };

const stepFor = (value: string, step: (value: string) => ToolStep) => (value ? step(value) : null);

const editFileStep = (path: string) => editStep([path]);

type HermesInput = { text: TextField; preview: string };

function hermesInput(args: unknown): HermesInput {
  if (typeof args !== "string") return { text: textFieldsOf(args), preview: "" };
  const parsed = parsedOrEmpty(args);
  return { text: textFieldsOf(parsed), preview: Object.keys(parsed).length === 0 ? args : "" };
}

function parsedOrEmpty(json: string): object {
  try {
    return readArgs(JSON.parse(json));
  } catch {
    return {};
  }
}

const editHermesFile = ({ text }: HermesInput) => stepFor(text("path"), editFileStep);

const HERMES_STEPS = new Map<string, (input: HermesInput) => ToolStep | null>([
  ["terminal", ({ text, preview }) => stepFor(text("command") || preview, commandStep)],
  ["read_file", ({ text, preview }) => stepFor(text("path") || preview, readStep)],
  ["write_file", editHermesFile],
  ["patch", editHermesFile],
  ["search_files", ({ text }) => searchStep(text("pattern") || text("query"))],
  ["web_search", ({ text }) => webSearchStep(text("query"))],
  ["skill_view", ({ text, preview }) => stepFor(text("name") || preview, readSkillStep)],
]);

function readSkillStep(name: string): ToolStep {
  return { kind: "skill", title: `Read ${titled(name)} skill` };
}

export function hermesStep(name: string, args: unknown): ToolStep {
  const input = hermesInput(args);
  return HERMES_STEPS.get(name)?.(input) ?? genericStep(name, args);
}

const OPENCLAW_MCP_PREFIXES = [/^mcp__openclaw__/, /^mcp__openclaw[-_]browser__/i];

type ToolCall = { name: string; args: unknown };

function unwrapOpenClawCall({ name, args }: ToolCall): ToolCall {
  const prefix = OPENCLAW_MCP_PREFIXES.find((pattern) => pattern.test(name));
  if (prefix) return unwrapOpenClawCall({ name: name.replace(prefix, ""), args });
  if (name === "tool_call") {
    const wrapped = readCall(args);
    if (Option.isSome(wrapped))
      return unwrapOpenClawCall({ name: wrapped.value.id, args: wrapped.value.args });
  }
  return { name: /^openclaw[._:-]browser$/i.test(name) ? "browser" : name, args };
}

const withoutBashWrapper = (command: string) =>
  command.replace(/^(\S*\/)?bash -l?c /, "").replace(/^(['"])(.*)\1$/s, "$2");

const bashStep = (text: TextField) =>
  stepFor(text("command"), (command) => commandStep(withoutBashWrapper(command)));

const javaScriptStep = (text: TextField) =>
  stepFor(text("code"), (code) => ({
    kind: "command",
    title: text("title") || "Ran JavaScript",
    detail: code,
  }));

const pathOf = (text: TextField) => text("path") || text("file_path");

const editOpenClawFile = (text: TextField) => stepFor(pathOf(text), editFileStep);

function subagentStep(text: TextField): ToolStep {
  const label = text("label");
  return {
    kind: "tool",
    title: label ? `Started ${label}` : "Started a subagent",
    ...withDetail(text("task")),
  };
}

const OPENCLAW_STEPS = new Map<string, (text: TextField) => ToolStep | null>([
  ["bash", bashStep],
  ["exec", (text) => bashStep(text) ?? javaScriptStep(text)],
  ["read", (text) => stepFor(pathOf(text), readStep)],
  ["write", editOpenClawFile],
  ["edit", editOpenClawFile],
  ["web_search", (text) => webSearchStep(text("query"))],
  ["web_fetch", (text) => stepFor(text("url"), fetchStep)],
  ["sessions_spawn", subagentStep],
]);

export function openClawStep(toolName: string, toolArgs: unknown): ToolStep {
  const { name, args } = unwrapOpenClawCall({ name: toolName, args: toolArgs });
  return OPENCLAW_STEPS.get(name)?.(textFieldsOf(args)) ?? genericStep(name, args);
}
