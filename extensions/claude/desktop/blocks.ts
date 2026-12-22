import { z } from "zod";
import { TOOL_OUTPUT_CHARS, claudeStep, type ToolStep } from "@otter/core/extension-kit";

const text = z.string().optional().catch(undefined);
const block = z.object({
  type: text,
  text,
  id: text,
  name: text,
  input: z.record(z.string(), z.unknown()).optional().catch(undefined),
  tool_use_id: text,
  content: z.unknown().optional(),
  is_error: z.boolean().optional().catch(undefined),
});
export type Block = z.infer<typeof block>;
const body = z.object({ content: z.union([z.string(), z.array(block.catch({}))]) });
export function contentBlocks(message: unknown): Block[] {
  const content = body.safeParse(message).data?.content;
  return typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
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
