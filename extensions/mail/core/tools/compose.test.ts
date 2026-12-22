import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { MailAccount, MessageDetail } from "@otter/contracts/mail-model";
import type { ToolArgs, ToolContext, ToolFiles } from "@otter/runtime/tool-input";
import { composeTools } from "./compose.ts";

const state = vi.hoisted(() => ({
  account: {} as unknown,
  source: null as unknown,
  saved: [] as Record<string, unknown>[],
}));
vi.mock("@otter/runtime/tool-input", async (original) => ({
  ...(await original<typeof import("@otter/runtime/tool-input")>()),
  mailbox: () => Effect.succeed(state.account),
}));
vi.mock("../operations/mail.ts", () => ({
  mail: {
    getMessage: () => Effect.succeed(state.source),
    saveDraft: (params: Record<string, unknown>) =>
      Effect.sync(() => {
        state.saved.push(params);
        return { draftId: "d1" };
      }),
  },
}));
vi.mock("../storage/attachment-cache.ts", () => ({
  getAttachmentBytes: (_account: string, _message: string, id: string) =>
    Effect.succeed(new TextEncoder().encode(id)),
}));

const account: MailAccount = { id: "ann", email: "ann@home.test", name: "Ann" };
const source: MessageDetail = {
  id: "m1",
  threadId: "t1",
  fromName: "Bob",
  fromEmail: "bob@shop.test",
  to: "ann@home.test",
  cc: "Carol <carol@shop.test>",
  subject: "Offer <1>",
  snippet: "",
  date: new Date(2026, 5, 15, 9, 30).getTime(),
  unread: false,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: true,
  bodyHtml: null,
  bodyText: "Hello\nAnn",
  attachments: [{ id: "file", filename: "offer.pdf", size: 9, mimeType: "application/pdf" }],
};
const files: ToolFiles = {
  save: () => Effect.succeed(""),
  read: (path: string) =>
    Effect.succeed({
      name: path.split("/").at(-1)!,
      bytes: new TextEncoder().encode("hi"),
    }),
};

const draft = async (args: ToolArgs, caller: Partial<ToolContext["caller"]> = {}) => {
  const tool = composeTools.find(({ name }) => name === "save_draft")!;
  await Effect.runPromise(tool.run(args, { caller } as ToolContext));
  return state.saved.at(-1)!;
};

beforeEach(() => {
  state.account = account;
  state.source = source;
  state.saved = [];
});

it("leaves a new message without a signature as plain text", async () => {
  expect(await draft({ to: "bob@shop.test", subject: "Hi", body: "Hello\n\n" })).toMatchObject({
    from: undefined,
    to: "bob@shop.test",
    cc: undefined,
    subject: "Hi",
    body: "Hello",
    bodyHtml: undefined,
    threadId: undefined,
    attachments: [],
  });
  expect(await draft({})).toMatchObject({ to: "", subject: "", body: "" });
});

it("puts the signature between what was written and the quoted original", async () => {
  state.account = { ...account, signature: " <b>Ann</b> " };
  const reply = await draft({ replyTo: "m1", body: "Yes & no" });
  expect(reply).toMatchObject({
    from: "ann@home.test",
    to: "Bob <bob@shop.test>",
    cc: undefined,
    subject: "Re: Offer <1>",
    threadId: "t1",
    attachments: [],
  });
  expect(reply.body).toMatch(
    /^Yes & no\n\n-- \nAnn\n\nOn .+, Bob <bob@shop\.test> wrote:\n> Hello\n> Ann$/,
  );
  expect(reply.bodyHtml).toMatch(
    /^<div>Yes &amp; no<\/div><br><br><div data-signature=""><b>Ann<\/b><\/div><br><div class="gmail_quote"><div>On .+, Bob &lt;bob@shop\.test&gt; wrote:<\/div><blockquote class="gmail_quote" style="[^"]+"><div>Hello<\/div><div>Ann<\/div><\/blockquote><\/div>$/,
  );
});

it("quotes the original's own HTML, and replies to everyone unless told whom", async () => {
  state.source = { ...source, bodyHtml: "<p>Hello</p>" };
  const reply = await draft({ replyTo: "m1", replyAll: true, body: "Yes" });
  expect(reply.cc).toBe("Carol <carol@shop.test>");
  expect(reply.bodyHtml).toContain('padding-left:1ex"><p>Hello</p></blockquote></div>');
  const given = { to: "x@y.test", cc: "z@y.test", subject: "New" };
  expect(await draft({ replyTo: "m1", replyAll: true, ...given })).toMatchObject({
    ...given,
    threadId: "t1",
  });
});

it("forwards the original with its files ahead of the ones attached, outside its thread", async () => {
  const forwarded = await draft(
    {
      forward: "m1",
      to: "dan@home.test",
      body: "FYI",
      attachments: ["/tmp/notes.md", "/tmp/x.constructor"],
    },
    { files },
  );
  expect(forwarded).toMatchObject({
    from: undefined,
    to: "dan@home.test",
    cc: undefined,
    subject: "Fwd: Offer <1>",
    threadId: undefined,
    attachments: [
      { name: "offer.pdf", mimeType: "application/pdf", size: 4, base64: "ZmlsZQ==" },
      { name: "notes.md", mimeType: "text/markdown", size: 2, base64: "aGk=" },
      { name: "x.constructor", mimeType: "application/octet-stream", size: 2, base64: "aGk=" },
    ],
  });
  expect(forwarded.body).toMatch(
    /^FYI\n\n---------- Forwarded message ----------\nFrom: Bob <bob@shop\.test>\nDate: .+\nSubject: Offer <1>\nTo: ann@home\.test\n\nHello\nAnn$/,
  );
  expect(forwarded.bodyHtml).toMatch(
    /^<div>FYI<\/div><br><div class="gmail_quote"><div>---------- Forwarded message ----------<\/div>.*<div>Subject: Offer &lt;1&gt;<\/div><div>To: ann@home\.test<\/div><br><div>Hello<\/div><div>Ann<\/div><\/div>$/,
  );
});

it("saves nothing when the original or the files can't be had", async () => {
  await expect(draft({ replyTo: "m1", forward: "m1" })).rejects.toThrow("not both");
  await expect(draft({ attachments: ["/tmp/notes.md"] })).rejects.toThrow("needs the Mac app");
  state.source = null;
  await expect(draft({ forward: "m1" })).rejects.toThrow("Message m1 was deleted.");
  expect(state.saved).toEqual([]);
});
