import { expect, it } from "vite-plus/test";
import { MAX_ATTACHMENT_TOTAL_BYTES } from "@otter/contracts/mail-model";
import { parseAttachments } from "./input.ts";

const file = (base64: string) => ({ name: "test.txt", mimeType: "text/plain", base64, size: 0 });

it("counts decoded bytes at the attachment limit, including padding on each file", () => {
  const almost = file("AAAA".repeat((MAX_ATTACHMENT_TOTAL_BYTES - 1) / 3));
  expect(parseAttachments([almost, file("YQ==")])?.map((a) => a.size)).toEqual([
    MAX_ATTACHMENT_TOTAL_BYTES - 1,
    1,
  ]);
  expect(() => parseAttachments([almost, file("YWI=")])).toThrow(/25 MB/);
});

it("preserves empty files and counts unpadded and wrapped base64", () => {
  expect(parseAttachments([file(""), file("YQ"), file("YW\r\nI=")])?.map((a) => a.size)).toEqual([
    0, 1, 2,
  ]);
});

it("never silently drops an attachment that hasn't loaded", () => {
  expect(() => parseAttachments([file("YQ=="), { name: "other.txt" }])).toThrow(/attachment/i);
  expect(() => parseAttachments([{ ...file(""), size: 12 }])).toThrow(/attachment/i);
  expect(() => parseAttachments([file("A")])).toThrow(/attachment/i);
  expect(() => parseAttachments([file("not a file!")])).toThrow(/attachment/i);
});
