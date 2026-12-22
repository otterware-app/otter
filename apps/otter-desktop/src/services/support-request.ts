import {
  MAX_SUPPORT_BODY,
  type SupportAgent,
  type SupportDiagnostics,
  type SupportReport,
} from "@otter/shared/support";
import { validSupportReport } from "./support-session.ts";

const MIN_SCREENSHOT_BYTES = 12;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

type Screenshot = { mime?: unknown; bytes?: unknown };

export type SupportRequest = {
  agent: SupportAgent["id"];
  report: SupportReport;
  body: string;
  diagnostics?: SupportDiagnostics | null;
  screenshot?: Screenshot;
};

export type SupportEvidence = {
  filename: string;
  contents: string | Uint8Array;
  instruction: string;
};

const isSupportAgent = (id: unknown): id is SupportAgent["id"] => id === "claude" || id === "codex";

const isSupportBody = (body: unknown): body is string =>
  typeof body === "string" && body.trim() !== "" && body.length <= MAX_SUPPORT_BODY;

export function parseSupportRequest(params: unknown): SupportRequest {
  const { agent, report, body, diagnostics, screenshot } = (params ?? {}) as {
    [key in keyof SupportRequest]?: unknown;
  };
  if (!isSupportAgent(agent) || !validSupportReport(report) || !isSupportBody(body))
    throw new Error("Invalid support session.");
  return {
    agent,
    report,
    body,
    diagnostics: diagnostics as SupportDiagnostics | null | undefined,
    screenshot: screenshot as Screenshot | undefined,
  };
}

const startsWith = (contents: Uint8Array, expected: number[]) =>
  expected.every((byte, index) => contents[index] === byte);
const textAt = (contents: Uint8Array, start: number, end: number) =>
  Buffer.from(contents.subarray(start, end)).toString();

const IMAGE_FORMATS = [
  {
    mime: "image/png",
    extension: "png",
    matches: (bytes: Uint8Array) => startsWith(bytes, [137, 80, 78, 71, 13, 10, 26, 10]),
  },
  {
    mime: "image/jpeg",
    extension: "jpg",
    matches: (bytes: Uint8Array) => startsWith(bytes, [255, 216, 255]),
  },
  {
    mime: "image/webp",
    extension: "webp",
    matches: (bytes: Uint8Array) =>
      textAt(bytes, 0, 4) === "RIFF" && textAt(bytes, 8, 12) === "WEBP",
  },
];

export function screenshotEvidence({ mime, bytes }: Screenshot): SupportEvidence {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length > MAX_SCREENSHOT_BYTES ||
    bytes.length < MIN_SCREENSHOT_BYTES
  )
    throw new Error("Choose a PNG, JPEG, or WebP screenshot under 5 MB.");
  const format = IMAGE_FORMATS.find((each) => each.mime === mime && each.matches(bytes));
  if (!format) throw new Error("Choose a PNG, JPEG, or WebP screenshot.");
  const filename = `screenshot.${format.extension}`;
  return {
    filename,
    contents: bytes,
    instruction: `\nThe user explicitly attached ./${filename}. Inspect it as evidence.\n`,
  };
}

export function diagnosticsEvidence(diagnostics: SupportDiagnostics): SupportEvidence {
  const contents = JSON.stringify(diagnostics, null, 2);
  if (contents.length > MAX_SUPPORT_BODY) throw new Error("The diagnostics file is too large.");
  return {
    filename: "Otter diagnostics.json",
    contents,
    instruction:
      "\nThe user included diagnostics in ./Otter diagnostics.json. Read that file as evidence.\n",
  };
}
