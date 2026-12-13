import { MAX_SUPPORT_BODY, parseSupportDraft, type SupportDraft } from "@otter/shared/support";

export function screenshotError(file: File): string | null {
  return /^image\/(png|jpeg|webp)$/.test(file.type) && file.size <= 5 * 1024 * 1024
    ? null
    : "Choose a PNG, JPEG, or WebP screenshot under 5 MB.";
}

export async function readDraftFile(file: File): Promise<SupportDraft> {
  if (file.size > MAX_SUPPORT_BODY * 4) throw new Error("The agent draft is too large.");
  return parseSupportDraft(await file.text(), file.name === "findings.md" ? "findings" : "issue");
}
