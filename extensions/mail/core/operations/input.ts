import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { MAX_ATTACHMENT_TOTAL_BYTES, type ComposeAttachment } from "@otter/contracts/mail-model";
import { evaluate } from "@otter/runtime/effects";
import { assertMailEnabled } from "../visibility.ts";
import { UserError } from "@otter/runtime/logger";

export class InvalidParameter extends Data.TaggedError("InvalidParameter")<{ field: string }> {
  override get message() {
    return `Invalid parameter: "${this.field}" must be a non-empty string.`;
  }
}

export function assertString(value: unknown, field: string) {
  if (typeof value !== "string" || !value.length) throw new InvalidParameter({ field });
  return value;
}

export const assertMailbox = (id: unknown) => assertMailEnabled(assertString(id, "accountId"));
export const requiredMailbox = (id: unknown) => evaluate(() => assertMailbox(id));

export const requiredString = (value: unknown, field: string) =>
  typeof value === "string" && value.length
    ? Effect.succeed(value)
    : Effect.fail(new InvalidParameter({ field }));

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string")
    ? (value as string[])
    : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export function parseAttachments(raw: unknown): ComposeAttachment[] | undefined {
  if (raw == null) return undefined;
  const invalid = () =>
    new UserError("An attachment could not be read. Add it again before sending.");
  if (!Array.isArray(raw)) throw invalid();
  if (!raw.length) return undefined;
  let total = 0;
  const files: ComposeAttachment[] = [];
  for (const file of raw as Partial<ComposeAttachment>[]) {
    if (
      typeof file?.name !== "string" ||
      typeof file?.mimeType !== "string" ||
      typeof file?.base64 !== "string"
    )
      throw invalid();
    const base64 = file.base64.replace(/\s/g, "");
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    const length = base64.length - padding;
    if (
      (!length && (file.size ?? 0) > 0) ||
      length % 4 === 1 ||
      (padding && base64.length % 4) ||
      /[^A-Za-z0-9+/_-]/.test(base64.slice(0, length))
    )
      throw invalid();
    const size = Math.floor((length * 3) / 4);
    total += size;
    if (total > MAX_ATTACHMENT_TOTAL_BYTES)
      throw new UserError("Attachments can total at most 25 MB.");
    files.push({ name: file.name, mimeType: file.mimeType, base64, size });
  }
  return files;
}
