import { expect, it } from "vite-plus/test";
import { imapMailboxKey, mailboxPrincipal, type ImapSettings } from "./mail.ts";

const settings: ImapSettings = {
  username: "Alice",
  imap: { host: "IN.example.test", port: 993, security: "tls" },
  smtp: { host: "OUT.example.test", port: 587, security: "starttls" },
};

it("keeps the same IMAP mailbox across host casing, TLS and credential changes", () => {
  const updated = {
    ...settings,
    password: "fake-secret",
    imap: { ...settings.imap, host: "in.example.test", security: "starttls" as const },
    smtp: { ...settings.smtp, host: "out.example.test", security: "tls" as const },
  };
  expect(imapMailboxKey(updated)).toBe(imapMailboxKey(settings));
  expect(mailboxPrincipal({ id: "a", imap: updated })).not.toContain("fake-secret");
  expect(mailboxPrincipal({ id: "gmail" })).toBeUndefined();
});

it("binds a draft to the account, case-sensitive login and both server addresses", () => {
  const principal = mailboxPrincipal({ id: "a", imap: settings });
  expect(mailboxPrincipal({ id: "b", imap: settings })).not.toBe(principal);
  for (const change of [
    { username: "alice" },
    { imap: { ...settings.imap, host: "new.example.test" } },
    { imap: { ...settings.imap, port: 143 } },
    { smtp: { ...settings.smtp, host: "new.example.test" } },
    { smtp: { ...settings.smtp, port: 465 } },
  ])
    expect(mailboxPrincipal({ id: "a", imap: { ...settings, ...change } })).not.toBe(principal);
});
