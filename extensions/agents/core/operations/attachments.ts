import { AccountChanged, captureAccount } from "@otter/runtime/account-copy";
import { attempt } from "@otter/runtime/effects";
import { throwIfAborted } from "@otter/runtime/pool";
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
    attempt(async (signal) => {
      const current = captureAccount();
      const items = p?.items;
      if (!Array.isArray(items)) throw new Error("A list of attachments is required.");
      const attachments: ChatAttachment[] = [];
      const errors: string[] = [];
      for (const item of items.slice(0, MAX_ATTACHMENTS)) {
        throwIfAborted(signal);
        const name = text(item?.name) || "Pasted image.png";
        try {
          if (!(item?.bytes instanceof Uint8Array)) throw new Error(`'${name}' could not be read.`);
          attachments.push(await stageAttachment(name, text(item.mime), item.bytes));
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
        if (!current()) throw new AccountChanged();
      }
      if (items.length > MAX_ATTACHMENTS) errors.push(limitMessage);
      return { attachments, errors };
    }),
  stagedAttachmentUri: (p) =>
    attempt(async () => ({ uri: await stagedAttachmentUri(text(p?.id), text(p?.name)) })),
} satisfies AgentHandlers;
