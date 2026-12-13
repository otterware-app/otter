import { expect, it } from "vite-plus/test";
import { hasRecipient, messageContent } from "./message";

const fields = {
  from: "alias@example.test",
  to: '"Clark, Freya" <freya@example.test>',
  cc: "   ",
  bcc: "archive@example.test",
  subject: "Example",
  text: "earlier snapshot",
};

it("uses the current editor contents for both drafts and delivery", () => {
  const editor = { getHTML: () => "<b>current</b>", getText: () => "current" };
  const draft = messageContent(fields, editor, []);
  expect(draft).toMatchObject({
    from: fields.from,
    cc: undefined,
    bcc: fields.bcc,
    body: "current",
    bodyHtml: '<div dir="auto"><b>current</b></div>',
    attachments: undefined,
  });
  expect(hasRecipient(draft.to)).toBe(true);
  expect(hasRecipient("A name")).toBe(false);
});

it("retains attachment identity and escapes plain text and the forwarded quotation once", () => {
  const files = [
    { key: "a", name: "example.txt", mimeType: "text/plain", base64: "eA==", size: 1 },
  ];
  const forwarded = messageContent({ ...fields, text: "Me & you" }, null, files, '\n"<b>"');
  expect(forwarded.body).toBe('Me & you\n"<b>"');
  expect(forwarded.bodyHtml).toBe('<div dir="auto">Me &amp; you<br>&quot;&lt;b&gt;&quot;</div>');
  expect(forwarded.attachments).toEqual(files);
});
