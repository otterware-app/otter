import { describe, expect, it, vi } from "vite-plus/test";
import type { MailboxRecord } from "@otter/contracts/agent-sync";

import type { MailAccount } from "@otter/contracts/mail-model";

vi.mock("electron", () => ({ app: {}, safeStorage: {}, shell: {}, BrowserWindow: {} }));
vi.mock("./otter-account.ts", () => ({
  getOtterUser: () => ({ id: "u" }),
  onOtterAccountChange: () => {},
  relayRequest: async () => null,
  RelayError: class extends Error {},
}));
vi.mock("../mail/storage/mail-store.ts", () => ({ getKv: () => "", setKv: () => {} }));

const { accountFromRecord, followed, linkRequest, shared } = await import("./linked-accounts.ts");

const PICTURE = "data:image/webp;base64,UklGRg==";
const imap = {
  username: "me@fastmail.com",
  imap: { host: "imap.fastmail.com", port: 993, security: "tls" as const },
  smtp: { host: "smtp.fastmail.com", port: 465, security: "tls" as const },
};
const record = (extra: Partial<MailboxRecord> = {}): MailboxRecord => ({
  email: "a@gmail.com",
  provider: "gmail",
  addedAt: 1,
  ...extra,
});

describe("linking", () => {
  it("links IMAP with its settings and no ID token", async () => {
    const idToken = vi.fn(async () => "token");
    const account = { id: "me@fastmail.com", email: "me@fastmail.com", name: "Me", imap };
    expect(await linkRequest({ ...account, provider: "imap" }, idToken)).toEqual({
      provider: "imap",
      imap,
    });
    expect(idToken).not.toHaveBeenCalled();
  });

  it("links Gmail and Outlook with an ID token, and nothing of their profile", async () => {
    const token = async (id: string) => `token-for-${id}`;
    const gmail = { id: "a@gmail.com", email: "a@gmail.com", name: "A", color: "#f00" };
    expect(await linkRequest(gmail, token)).toEqual({ idToken: "token-for-a@gmail.com" });
    expect(await linkRequest({ ...gmail, provider: "outlook" }, token)).toEqual({
      provider: "outlook",
      idToken: "token-for-a@gmail.com",
    });
  });
});

describe("what the account knows of a mailbox", () => {
  it("never an Outlook photo, only this device's to read", () => {
    const outlook: MailAccount = {
      id: "me@contoso.com",
      email: "me@contoso.com",
      name: "Me",
      provider: "outlook",
      picture: "data:image/jpeg;base64,AAAA",
      signature: "<p>Me</p>",
    };
    expect(shared(outlook)).toEqual({
      provider: "outlook",
      services: ["mail", "calendar"],
      name: "Me",
      signature: "<p>Me</p>",
    });
  });

  it("never Gmail's signature or addresses, which Gmail keeps", () => {
    const gmail: MailAccount = {
      id: "a@gmail.com",
      email: "a@gmail.com",
      name: "A",
      signature: "<p>A</p>",
      sendAs: ["b@example.com"],
      services: ["calendar"],
    };
    expect(shared(gmail)).toEqual({ provider: "gmail", name: "A", services: ["calendar"] });
  });

  it("arrives as a mailbox signed out here, with what its sign-in was granted", () => {
    expect(accountFromRecord(record({ services: ["mail", "calendar"] }))).not.toHaveProperty(
      "services",
    );
    expect(accountFromRecord(record({ services: ["calendar"], color: "#0a0" }))).toEqual({
      id: "a@gmail.com",
      email: "a@gmail.com",
      name: "a@gmail.com",
      services: ["calendar"],
      color: "#0a0",
    });
    expect(
      accountFromRecord(record({ email: "me@fastmail.com", provider: "imap", imap, name: "Me" })),
    ).toEqual({
      id: "me@fastmail.com",
      email: "me@fastmail.com",
      name: "Me",
      provider: "imap",
      imap,
    });
  });
});

describe("following the account's record", () => {
  const here: MailAccount = {
    id: "a@gmail.com",
    email: "a@gmail.com",
    name: "Ada",
    picture: "https://google.example/ada.png",
    signature: "<p>Gmail's</p>",
    services: ["mail"],
  };

  it("takes the label, color and pictures, and clears what the account cleared", () => {
    const next = followed(
      { ...here, displayName: "Old", customPicture: PICTURE },
      record({ color: "#f00", aliasPictures: { "b@x.com": PICTURE } }),
      true,
    );
    expect(next).toMatchObject({ color: "#f00", aliasPictures: { "b@x.com": PICTURE } });
    expect(next).not.toHaveProperty("displayName");
    expect(next).not.toHaveProperty("customPicture");
  });

  it("leaves what a sign-in here keeps current: Google's name and picture, its grant", () => {
    const next = followed(
      here,
      record({ name: "Stale", picture: "https://old", services: [] }),
      true,
    );
    expect(next).toMatchObject({ name: "Ada", picture: here.picture, services: ["mail"] });
    const out = followed(here, record({ name: "Ada L.", services: ["calendar"] }), false);
    expect(out).toMatchObject({ name: "Ada L.", services: ["calendar"] });
  });

  it("never Gmail's signature, but Outlook's and IMAP's", () => {
    expect(followed(here, record(), true).signature).toBe("<p>Gmail's</p>");
    const outlook = { ...here, provider: "outlook" as const };
    expect(followed(outlook, record({ signature: "<p>New</p>" }), true).signature).toBe(
      "<p>New</p>",
    );
  });
});
