import type { PermissionMode, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { MCP_SERVER_NAME } from "@otter/otter-desktop/extension-kit";
import type { ApprovalRequest, RuntimeMode } from "@otter/core/extension-kit";

export function permissionMode(mode: RuntimeMode): PermissionMode {
  return mode === "full-access"
    ? "bypassPermissions"
    : mode === "auto-accept-edits"
      ? "acceptEdits"
      : "default";
}

function isReadOnlyTool(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === "read" ||
    n.includes("view") ||
    n.includes("grep") ||
    n.includes("glob") ||
    n.includes("search")
  );
}

export function approvalKind(name: string): ApprovalRequest["kind"] {
  const n = name.toLowerCase();
  if (isReadOnlyTool(name)) return "tool";
  if (/bash|command|shell|terminal/.test(n)) return "command";
  if (/edit|write|file|patch|replace|create|delete/.test(n)) return "fileChange";
  return "tool";
}

export const APPROVAL_TITLES: Record<ApprovalRequest["kind"], string> = {
  command: "Command approval",
  fileChange: "File change approval",
  permission: "Permission approval",
  tool: "Tool approval",
};

export const OTTER_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;

export function summarizeTool(name: string, input: Record<string, unknown>): string {
  const command = input.command ?? input.cmd;
  if (typeof command === "string" && command.trim())
    return `${name}: ${command.trim().slice(0, 400)}`;
  const file = input.file_path ?? input.path ?? input.notebook_path;
  if (typeof file === "string" && file) return `${name}: ${file}`;
  if (typeof input.description === "string" && input.description.trim())
    return `${name}: ${input.description.trim()}`;
  const json = JSON.stringify(input);
  return json.length <= 400 ? `${name}: ${json}` : `${name}: ${json.slice(0, 397)}...`;
}

export function sessionPermissionUpdates(
  name: string,
  suggestions: PermissionUpdate[] | undefined,
): PermissionUpdate[] {
  const scoped = (suggestions ?? []).map((s): PermissionUpdate => ({
    ...s,
    destination: "session",
  }));
  return scoped.length > 0
    ? scoped
    : [
        {
          type: "addRules",
          rules: [{ toolName: name }],
          behavior: "allow",
          destination: "session",
        },
      ];
}
