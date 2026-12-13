import type { ComposeAttachment } from "../../client/types.ts";
import { normalizeAddressList, parseAddressEntry, splitAddressList } from "../../client/address.ts";
import { textToHtml } from "@otter/otter-web/extension-kit/editor/text-to-html";

export type MessageFields = {
  from?: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  html?: string;
};

export function hasRecipient(to: string) {
  return splitAddressList(to).some((entry) => parseAddressEntry(entry).email.includes("@"));
}

export function messageContent(
  fields: MessageFields,
  editor: { getText(): string; getHTML(): string } | null,
  files: ComposeAttachment[],
  quoted = "",
) {
  const plain = editor?.getText() ?? fields.text;
  const html = editor?.getHTML() ?? fields.html ?? textToHtml(plain);
  return {
    from: fields.from,
    to: normalizeAddressList(fields.to),
    cc: normalizeAddressList(fields.cc) || undefined,
    bcc: normalizeAddressList(fields.bcc) || undefined,
    subject: fields.subject,
    body: plain + quoted,
    bodyHtml: `<div dir="auto">${html}${textToHtml(quoted)}</div>`,
    attachments: files.length ? files : undefined,
  };
}
