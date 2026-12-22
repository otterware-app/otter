import * as Option from "effect/Option";
import * as S from "effect/Schema";

import type { ChatSessionMessage } from "@otter/core/extension-kit";
import { contentBlocks, toolResultText, stepUnlessHidden, type Block } from "./blocks.ts";

const entry = S.Struct({
  type: S.String,
  message: S.optional(S.Unknown),
  parent_tool_use_id: S.optional(S.NullOr(S.String)),
});
const readEntry = S.decodeUnknownOption(entry);

export function chatHistory(messages: unknown[]): ChatSessionMessage[] {
  const hiddenTools = new Set<string>();
  return messages
    .flatMap((value) => Option.getOrUndefined(readEntry(value)) ?? [])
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
