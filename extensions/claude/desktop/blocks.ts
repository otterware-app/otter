import { TOOL_OUTPUT_CHARS, claudeStep, type ToolStep } from "@otter/core/extension-kit";

export type Block = {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};

export function contentBlocks(message: unknown): Block[] {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

export function stepUnlessHidden(block: Block, hiddenTools: Set<string>): ToolStep | null {
  if (block.type !== "tool_use" || !block.name) return null;
  const step = claudeStep(block.name, block.input ?? {});
  if (!step && block.id) hiddenTools.add(block.id);
  return step;
}

export function toolResultText({ content }: Block): string {
  return fullText(content).slice(0, TOOL_OUTPUT_CHARS);
}

function fullText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
    .join("\n");
}
