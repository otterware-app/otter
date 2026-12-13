import { describe, expect, it } from "vite-plus/test";
import { buildMime, completeAddresses, senderOf } from "@otter/extension-mail/core/outgoing";
import type { MailAccount } from "@otter/contracts/mail-model";

const account: MailAccount = {
  id: "me@icloud.com",
  email: "me@icloud.com",
  name: "Sam Lee",
  provider: "imap",
  sendAs: ["hello@samlee.dev"],
};

describe("senderOf", () => {
  it("sends from the mailbox's own address by default", () => {
    expect(senderOf(account)).toEqual({
      email: "me@icloud.com",
      from: "Sam Lee <me@icloud.com>",
    });
  });

  it("sends from another of its addresses, spelled as the mailbox has it", () => {
    expect(senderOf(account, "Hello@SamLee.dev")).toEqual({
      email: "hello@samlee.dev",
      from: "Sam Lee <hello@samlee.dev>",
    });
  });

  it("refuses an address that isn't the mailbox's", () => {
    expect(() => senderOf(account, "someone@else.com")).toThrow(/can't send from/);
  });
});

describe("senderOf for drafts", () => {
  it("keeps an address the mailbox no longer has, so saving never fails", () => {
    expect(senderOf(account, "old@samlee.dev", { draft: true }).email).toBe("old@samlee.dev");
    expect(() => senderOf(account, "old@samlee.dev")).toThrow(/can't send from/);
  });

  it("still refuses what isn't one address", () => {
    expect(() => senderOf(account, "a@b.com, c@d.com", { draft: true })).toThrow();
  });
});

describe("completeAddresses", () => {
  it("keeps whole addresses, named or bare", () => {
    expect(completeAddresses('"Lee, Sam" <sam@lee.dev>, bo@x.co, José <jose@example.com>')).toBe(
      '"Lee, Sam" <sam@lee.dev>, bo@x.co, José <jose@example.com>',
    );
  });

  it("drops a recipient still being typed, so a draft saves", () => {
    for (const typing of ["jo", "José", "bob@", "Bob <bob@x", "Bob <bob@x.com> and", "a b@x.com"]) {
      expect(completeAddresses(`sam@lee.dev, ${typing}`)).toBe("sam@lee.dev");
    }
    expect(
      buildMime({ from: "me@x.co", to: completeAddresses("José"), subject: "", body: "" }),
    ).not.toMatch(/^To:/m);
  });
});
