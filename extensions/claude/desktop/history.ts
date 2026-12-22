import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ChatSessionMessage } from "@otter/core/extension-kit";
import { contentBlocks, toolResultText, stepUnlessHidden, type Block } from "./blocks.ts";

export function chatHistory(messages: SessionMessage[]): ChatSessionMessage[] {
  const hiddenTools = new Set<string>();
  return messages
    .filter((message) => !message.parent_tool_use_id)
    .flatMap(({ type, message }) => {
      const blocks = contentBlocks(message);
      if (type === "user") return blocks.flatMap((block) => userEntry(block, hiddenTools));
      if (type === "assistant")
        return blocks.flatMap((block) => assistantEntry(block, hiddenTools));
      return [];
    });
}

function userEntry(block: Block, hiddenTools: Set<string>): ChatSessionMessage[] {
  if (block.type === "text" && block.text) return [{ role: "user", text: block.text }];
  if (block.type !== "tool_result") return [];
  const isHidden = block.tool_use_id && hiddenTools.has(block.tool_use_id);
  return isHidden ? [] : [{ role: "tool", text: toolResultText(block) }];
}

function assistantEntry(block: Block, hiddenTools: Set<string>): ChatSessionMessage[] {
  if (block.type === "text" && block.text) return [{ role: "assistant", text: block.text }];
  const step = stepUnlessHidden(block, hiddenTools);
  return step ? [{ role: "assistant", text: "", toolCalls: [step] }] : [];
}
