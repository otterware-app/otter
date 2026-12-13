export { computeReply, computeReplyAll, prefixSubject } from "@otter/shared/mail-address";
import { formatFullDate } from "./format.ts";
import type { MessageSummary } from "./types.ts";

export function splitPlainQuote(text: string): [string, string] {
  const lines = text.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    const quoteRunFollows = lines
      .slice(i)
      .every((l) => l.trim() === "" || l.trimStart().startsWith(">"));
    if (
      /^On .+wrote:$/i.test(line) ||
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(line) ||
      (line.startsWith(">") && quoteRunFollows)
    ) {
      const main = lines.slice(0, i).join("\n").trimEnd();
      if (main.trim().length < 20) return [text, ""];
      return [main, lines.slice(i).join("\n")];
    }
  }
  return [text, ""];
}

export function replyBlock(
  source: MessageSummary & { bodyText?: string | null; bodyHtml?: string | null },
  htmlToText: (html: string) => string,
  formatDate = formatFullDate,
): string {
  const body = source.bodyText ?? (source.bodyHtml ? htmlToText(source.bodyHtml) : "");
  if (!body.trim()) return "";
  const from = source.fromName || source.fromEmail;
  const quote = body
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `\n\nOn ${formatDate(source.date)}, ${from} wrote:\n${quote}`;
}

/** What a forward quotes: the message's text, or its HTML's (`htmlToText`). */
export function forwardBlock(
  source: MessageSummary & { bodyText?: string | null; bodyHtml?: string | null },
  htmlToText: (html: string) => string,
  formatDate = formatFullDate,
): string {
  const fromDisplay = source.fromName
    ? `${source.fromName} <${source.fromEmail}>`
    : source.fromEmail;
  const body = source.bodyText ?? (source.bodyHtml ? htmlToText(source.bodyHtml) : "");
  return `\n\n---------- Forwarded message ----------\nFrom: ${fromDisplay}\nDate: ${formatDate(source.date)}\nSubject: ${source.subject}\nTo: ${source.to}\n\n${body}`;
}
