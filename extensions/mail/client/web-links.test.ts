import { describe, expect, it } from "vite-plus/test";

import { gmailWebLink } from "./web-links.ts";

describe("gmailWebLink", () => {
  it("reads the message an agent links", () => {
    expect(gmailWebLink("https://mail.google.com/mail/u/0/#inbox/1a1f89f2f5fd2ae4")).toEqual({
      id: "1a1f89f2f5fd2ae4",
    });
    expect(gmailWebLink("https://mail.google.com/mail/#all/1A1F89F2F5FD2AE4")).toEqual({
      id: "1a1f89f2f5fd2ae4",
    });
    expect(gmailWebLink("https://mail.google.com/mail/u/0/#search/eid/1a1f89f2f5fd2ae4")).toEqual({
      id: "1a1f89f2f5fd2ae4",
    });
  });

  it("names the account when the link does", () => {
    expect(
      gmailWebLink("https://mail.google.com/mail/u/you%40gmail.com/#inbox/1a1f89f2f5fd2ae4"),
    ).toEqual({ id: "1a1f89f2f5fd2ae4", email: "you@gmail.com" });
    expect(
      gmailWebLink("https://mail.google.com/mail/?authuser=You@gmail.com#all/1a1f89f2f5fd2ae4"),
    ).toEqual({ id: "1a1f89f2f5fd2ae4", email: "you@gmail.com" });
  });

  it("leaves other links alone", () => {
    expect(gmailWebLink("https://mail.google.com/mail/u/0/#inbox")).toBeNull();
    expect(gmailWebLink("https://mail.google.com/mail/u/0/#inbox/FMfcgzQbfLQx")).toBeNull();
    expect(gmailWebLink("https://example.com/#inbox/1a1f89f2f5fd2ae4")).toBeNull();
    expect(gmailWebLink("mailto:you@gmail.com")).toBeNull();
  });
});
