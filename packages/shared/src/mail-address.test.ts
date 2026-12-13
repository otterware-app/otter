import { describe, expect, it } from "vite-plus/test";
import { formatAddressEntry, parseAddressEntry, splitAddressList } from "./mail-address.ts";

describe("mail recipients", () => {
  it("round trips a quoted name containing a literal quote, a comma and a backslash", () => {
    const name = 'Pat "AJ, Jr." Lee \\ Finance';
    const entry = formatAddressEntry(name, "pat@example.com");
    expect(splitAddressList(entry + ", sam@example.com")).toEqual([entry, "sam@example.com"]);
    expect(parseAddressEntry(entry)).toEqual({ name, email: "pat@example.com" });
  });

  it("folds line breaks within an address for every sender", () => {
    expect(splitAddressList("Ada\r\nLee <ada@example.com>,\nSam <sam@example.com>")).toEqual([
      "Ada Lee <ada@example.com>",
      "Sam <sam@example.com>",
    ]);
  });
});
