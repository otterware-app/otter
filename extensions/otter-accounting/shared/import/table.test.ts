import { describe, expect, it } from "vite-plus/test";

import * as XLSX from "@e965/xlsx";

import { decodeText, readDelimited, readWorkbook } from "./table.ts";

describe("decodeText", () => {
  it("reads UTF-8 and drops its byte order mark", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Café €")]);
    expect(decodeText(bytes)).toBe("Café €");
  });

  it("reads what isn't UTF-8 as Windows-1252", () => {
    expect(decodeText(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80]))).toBe("Café €");
  });

  it("reads UTF-16 by its byte order mark", () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x43, 0x00, 0xe9, 0x00]))).toBe("Cé");
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x43, 0x00, 0xe9]))).toBe("Cé");
  });
});

describe("readDelimited", () => {
  it("reads commas, with quoted commas, quotes and newlines", () => {
    const text = 'Date,Payee,Note\r\n2026-01-31,"Doe, John","said ""hi""\nthen left"\r\n';
    expect(readDelimited(text)).toEqual([
      ["Date", "Payee", "Note"],
      ["2026-01-31", "Doe, John", 'said "hi"\nthen left'],
    ]);
  });

  it("finds semicolons under decimal commas and a preamble", () => {
    const text = [
      "Laatste saldo;1.862,50 EUR",
      ";",
      "Datum;Naam;Bedrag",
      "31/01/2026;Bakker, Jan;-4,50",
      '30/01/2026;"Smith; Sons";1.250,00',
    ].join("\n");
    expect(readDelimited(text)).toEqual([
      ["Laatste saldo", "1.862,50 EUR"],
      ["Datum", "Naam", "Bedrag"],
      ["31/01/2026", "Bakker, Jan", "-4,50"],
      ["30/01/2026", "Smith; Sons", "1.250,00"],
    ]);
  });

  it("finds tabs and pipes", () => {
    expect(readDelimited("a\tb, c\td\n1\t2\t3")).toEqual([
      ["a", "b, c", "d"],
      ["1", "2", "3"],
    ]);
    expect(readDelimited("a|b|c\n1|2|3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("skips blank lines and trims cells", () => {
    expect(readDelimited("\n a , b \n\n,\n 1 ,\n")).toEqual([
      ["a", "b"],
      ["1", ""],
    ]);
  });

  it("reads a file with one column", () => {
    expect(readDelimited("only\nthis")).toEqual([["only"], ["this"]]);
  });
});

describe("readWorkbook", () => {
  it("preserves the workbook reader's explanation for a truncated file", async () => {
    await expect(readWorkbook(new Uint8Array([80, 75, 3, 4, 0, 0]))).rejects.toThrow(
      "Unsupported ZIP file",
    );
  });

  it("reads dates as days and numbers as plain decimals", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet(
        [
          ["Date", "Amount", " Note "],
          [new Date(Date.UTC(2026, 0, 31)), -1234.56, "Rent"],
          [],
          [new Date(Date.UTC(2026, 1, 1, 18, 30)), 1e21, 0.0000001],
        ],
        { cellDates: true },
      ),
      "January",
    );
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["x"]]), "Other");
    const bytes = new Uint8Array(XLSX.write(book, { bookType: "xlsx", type: "array" }));

    expect(await readWorkbook(bytes)).toEqual([
      {
        name: "January",
        rows: [
          ["Date", "Amount", "Note"],
          ["2026-01-31", "-1234.56", "Rent"],
          ["2026-02-01", "1000000000000000000000", "0.0000001"],
        ],
      },
      { name: "Other", rows: [["x"]] },
    ]);
  });
});
