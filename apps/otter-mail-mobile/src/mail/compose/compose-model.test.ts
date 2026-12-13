import type { MailAccount, MessageDetail } from "@otter/client/mail/types";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { expect, it } from "vite-plus/test";

import type { RecoveryDraft } from "../draft-recovery.ts";
import type { Mailbox } from "../mailboxes.ts";
import {
  composeMailbox,
  composePayload,
  initialMessage,
  readyToSend,
  replaceSignature,
} from "./compose-model.ts";

const account: MailAccount = {
  id: "a",
  email: "Me@example.test",
  name: "Me",
  sendAs: ["work@example.test"],
  signature: "<b>Me</b>",
};
const mailbox: Mailbox = { account, look: account, enabled: true };
const work: Mailbox = {
  ...mailbox,
  alias: "work@example.test",
  look: { ...account, id: "work@example.test" },
};
const source: MessageDetail = {
  id: "m",
  threadId: "t",
  fromEmail: "sender@example.test",
  fromName: "Sender",
  to: account.email,
  replyTo: "events@example.test",
  subject: "Meeting",
  bodyText: "Hi",
  bodyHtml: "<strong>Hi</strong>",
  attachments: [],
  date: 42,
  snippet: "Hi",
  unread: true,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
};

it("never substitutes another mailbox for a removed account or draft owner", () => {
  expect(composeMailbox([mailbox])).toBe(mailbox);
  expect(composeMailbox([mailbox], "removed")).toBeUndefined();
  const recovered: RecoveryDraft = {
    id: "local",
    account: work.look.id,
    sender: { id: "me@example.test", address: "work@example.test" },
    fields: { to: "", cc: "", bcc: "", subject: "", body: "" },
    bodyHtml: "",
    updated: 0,
    anchor: { sessionKey: "session", draftId: null, messageId: null, revision: null },
  };
  expect(composeMailbox([mailbox, work], undefined, recovered)).toBe(work);
  expect(composeMailbox([mailbox], undefined, recovered)).toBe(mailbox);
  expect(
    composeMailbox([mailbox], undefined, {
      ...recovered,
      sender: { id: "other", address: "other@example.test" },
    }),
  ).toBeUndefined();
});

it("only recovers an IMAP draft for its recorded login, even with a matching address and alias", () => {
  const original: MailAccount = {
    ...account,
    provider: "imap",
    imap: {
      username: "original",
      imap: { host: "in.example.test", port: 993, security: "tls" },
      smtp: { host: "out.example.test", port: 587, security: "starttls" },
    },
  };
  const originalAlias = { ...work, account: original };
  const other = {
    ...originalAlias,
    account: { ...original, imap: { ...original.imap!, username: "new" } },
  };
  const draft: RecoveryDraft = {
    id: "local",
    account: work.look.id,
    principal: mailboxPrincipal(original),
    sender: { id: account.id, address: work.look.id },
    fields: { to: "", cc: "", bcc: "", subject: "", body: "Private" },
    bodyHtml: "",
    updated: 0,
    anchor: { sessionKey: "session", draftId: null, messageId: null, revision: null },
  };
  expect(composeMailbox([other, mailbox], work.look.id, draft)).toBeUndefined();
  expect(
    composeMailbox([originalAlias], work.look.id, { ...draft, principal: undefined }),
  ).toBeUndefined();
  expect(composeMailbox([originalAlias], work.look.id, draft)).toBe(originalAlias);
  const restored = { ...mailbox, account: original };
  expect(composeMailbox([restored], work.look.id, draft)).toBe(restored);
});

it("uses the chosen mailbox address and shared Reply-To rules without quoting twice", () => {
  const draft = initialMessage(
    work,
    { replyTo: "m", mode: "reply" },
    source,
    undefined,
    () => "today",
  );
  expect(draft.sender.address).toBe(work.alias);
  expect(draft.fields.to).toBe(source.replyTo);
  expect(draft.fields.subject).toBe("Re: Meeting");
  expect(draft.reply).toEqual({ id: "m", threadId: "t" });
  expect(replaceSignature("Answer" + draft.fields.body, "\n\nMe", "\n\nWork", draft.quote)).toBe(
    "Answer\n\nWork" + draft.quote,
  );
  expect(replaceSignature("Changed" + draft.quote, "\n\nMe", "\n\nWork", draft.quote)).toBe(
    "Changed" + draft.quote,
  );
});

it("preserves remote HTML until its body is edited and validates every recipient", () => {
  const draft = initialMessage(mailbox, { draft: "m" }, source, undefined, () => "today");
  const original = { text: draft.fields.body, html: draft.html };
  const payload = composePayload(account.email, draft.fields, original, []);
  expect(payload.bodyHtml).toBe(source.bodyHtml);
  expect(readyToSend(payload)).toBe(true);
  expect(readyToSend({ ...payload, bcc: "broken" })).toBe(false);
  expect(readyToSend({ ...payload, to: '"Doe, Jane" <jane@example.test>' })).toBe(true);
  expect(readyToSend({ ...payload, to: "", cc: "", bcc: "" })).toBe(false);
  expect(
    composePayload(account.email, { ...draft.fields, body: "<edit>" }, original, []).bodyHtml,
  ).toBe("<div>&lt;edit&gt;</div>");
});
