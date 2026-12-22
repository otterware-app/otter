import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import { TOOL_OUTPUT_CHARS, claudeStep, type ToolStep } from "@otter/core/extension-kit";

const text = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const block = S.Struct({
  type: text,
  text,
  id: text,
  name: text,
  input: S.optional(S.Record(recordKey, S.Unknown)).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  tool_use_id: text,
  content: S.optional(S.Unknown),
  is_error: S.optional(S.Boolean).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
});
export type Block = typeof block.Type;
const body = S.Struct({
  content: S.Union([
    S.String,
    S.Array(block.pipe(S.catchDecoding(() => Effect.succeed(Option.some({}))))),
  ]),
});
const readBody = S.decodeUnknownOption(body);

export function contentBlocks(message: unknown): readonly Block[] {
  const content = Option.getOrUndefined(readBody(message))?.content;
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
