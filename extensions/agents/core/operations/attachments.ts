import * as Effect from "effect/Effect";
import { AccountChanged, captureAccount } from "@otter/runtime/account-copy";
import { ATTACHMENTS_DIR, stageAttachment, stagedAttachmentUri } from "../attachments.ts";
import type { ChatAttachment } from "@otter/contracts/agent-provider";
import { text, type AgentHandlers } from "./input.ts";

const MAX_ATTACHMENTS = 10;
const limitMessage = `You can attach up to ${MAX_ATTACHMENTS} files per message.`;

function stagedPath(path: string) {
  if (typeof path !== "string" || !path.startsWith(ATTACHMENTS_DIR + "/")) return false;
  return path
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !part.includes("\\") &&
        !part.includes("\0"),
    );
}

export function attachmentsOf(items: ChatAttachment[] | undefined): ChatAttachment[] {
  if (items === undefined) return [];
  if (!Array.isArray(items)) throw new Error("Invalid attachments.");
  if (items.length > MAX_ATTACHMENTS) throw new Error(limitMessage);
  return Array.from(items, (item) => {
    if (
      !text(item?.id) ||
      !stagedPath(item.path) ||
      !text(item.name) ||
      !text(item.mime) ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      (item.kind !== "file" && item.kind !== "image")
    ) {
      throw new Error("An attachment is invalid. Add it again before sending.");
    }
    const { id, name, mime, path, size, kind } = item;
    return { id: id.trim(), name, mime, path, size, kind };
  });
}

export const attachmentOperations = {
  stageAttachments: (p) =>
    Effect.gen(function* () {
      const current = captureAccount();
      const items = p?.items;
      if (!Array.isArray(items))
        return yield* Effect.fail(new Error("A list of attachments is required."));
      const attachments: ChatAttachment[] = [];
      const errors: string[] = [];
      for (const item of items.slice(0, MAX_ATTACHMENTS)) {
        const name = text(item?.name) || "Pasted image.png";
        if (!(item?.bytes instanceof Uint8Array)) errors.push(`'${name}' could not be read.`);
        else {
          const result = yield* Effect.result(stageAttachment(name, text(item.mime), item.bytes));
          if (result._tag === "Failure") errors.push(result.failure.message);
          else attachments.push(result.success);
        }
        if (!current()) return yield* Effect.fail(new AccountChanged());
      }
      if (items.length > MAX_ATTACHMENTS) errors.push(limitMessage);
      return { attachments, errors };
    }),
  stagedAttachmentUri: (p) =>
    Effect.map(stagedAttachmentUri(text(p?.id), text(p?.name)), (uri) => ({ uri })),
} satisfies AgentHandlers;
