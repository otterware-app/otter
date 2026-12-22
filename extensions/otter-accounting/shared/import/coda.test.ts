import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { importLineSchema } from "@otter/contracts/accounting";

import { isCoda, parseCoda } from "./coda.ts";
const readImportLine = S.decodeUnknownSync(importLineSchema);

/** A 128-character record with each text at its position, counted from 1 as the standard does. */
function record(...fields: [position: number, text: string][]): string {
  const cells = Array.from({ length: 128 }, () => " ");
  for (const [position, text] of fields) {
    [...text].forEach((character, index) => (cells[position - 1 + index] = character));
  }
  return cells.join("");
}

const figures = (cents: number) => `${String(cents).padStart(14, "0")}0`;

const header = record(
  [1, "0"],
  [2, "0000"],
  [6, "020226"],
  [12, "539"],
  [15, "05"],
  [25, "00099449"],
  [35, "ACME BV"],
  [61, "GKCCBEBB"],
  [72, "00123456789"],
  [84, "00000"],
  [128, "2"],
);

const oldBalance = (cents: number) =>
  record(
    [1, "1"],
    [2, "2"],
    [3, "001"],
    [6, "BE68539007547034"],
    [40, "EUR"],
    [43, "0"],
    [44, figures(cents)],
    [59, "300126"],
    [65, "ACME BV"],
    [91, "Zichtrekening"],
    [126, "001"],
  );

type Movement = {
  sequence: string;
  detail?: string;
  reference?: string;
  cents: number;
  code?: string;
  communication?: string;
  globalisation?: string;
  next?: string;
  link?: string;
};

function movement(m: Movement): string {
  return record(
    [1, "21"],
    [3, m.sequence],
    [7, m.detail ?? "0000"],
    [11, m.reference ?? `REF${m.sequence}`],
    [32, m.cents < 0 ? "1" : "0"],
    [33, figures(Math.abs(m.cents))],
    [48, "300126"],
    [54, m.code ?? "00150000"],
    [62, m.communication ?? "0"],
    [116, "310126"],
    [122, "001"],
    [125, m.globalisation ?? "0"],
    [126, m.next ?? "0"],
    [128, m.link ?? "0"],
  );
}

const newBalance = (cents: number) =>
  record(
    [1, "8"],
    [2, "001"],
    [5, "BE68539007547034"],
    [39, "EUR"],
    [42, cents < 0 ? "1" : "0"],
    [43, figures(Math.abs(cents))],
    [58, "310126"],
    [128, "0"],
  );

const trailer = record([1, "9"], [17, "000010"], [23, figures(0)], [38, figures(0)], [128, "2"]);

const statement = (opening: number, closing: number, ...movements: string[]) =>
  [header, oldBalance(opening), ...movements, newBalance(closing), trailer].join("\r\n");

describe("isCoda", () => {
  it("knows a CODA file by its header record", () => {
    expect(isCoda(statement(0, 0))).toBe(true);
    expect(isCoda(`\n${header}\n`)).toBe(true);
  });

  it("isn't taken in by a CSV or a shorter line", () => {
    expect(isCoda("Date;Amount\n31/01/2026;1,00")).toBe(false);
    expect(isCoda(header.slice(0, 100))).toBe(false);
    expect(isCoda("")).toBe(false);
  });
});

describe("parseCoda", () => {
  it("reads the account, its balances and a simple movement", () => {
    const [read, ...others] = parseCoda(
      statement(
        100000,
        98750,
        movement({ sequence: "0001", cents: -1250, communication: "0RENT   JANUARY" }),
      ),
    );
    expect(others).toEqual([]);
    expect(read).toEqual({
      iban: "BE68539007547034",
      currency: "EUR",
      holder: "ACME BV",
      openingMinor: 100000,
      closingMinor: 98750,
      lines: [
        {
          bookedOn: "2026-01-31",
          valueOn: "2026-01-30",
          amountMinor: -1250,
          description: "RENT JANUARY",
          counterparty: null,
          counterpartyAccount: null,
          reference: null,
          externalId: "REF0001",
          raw: {
            "Bank reference": "REF0001",
            "Transaction code": "00150000",
            Communication: "RENT JANUARY",
          },
        },
      ],
    });
    expect(() => readImportLine(read!.lines[0])).not.toThrow();
  });

  it("writes a structured communication as the reference people know", () => {
    const [read] = parseCoda(
      statement(
        0,
        25000,
        movement({ sequence: "0001", cents: 25000, communication: "1101123456789002" }),
      ),
    );
    expect(read!.lines[0]).toMatchObject({
      amountMinor: 25000,
      reference: "+++123/4567/89002+++",
      description: "+++123/4567/89002+++",
    });
  });

  it("joins a movement's continuation records, with its counterparty", () => {
    const [read] = parseCoda(
      statement(
        0,
        -7500,
        movement({
          sequence: "0001",
          cents: -7500,
          communication: `0${"INVOICE 2026-001 FOR THE WORK DONE IN DECEMBER, AS AG"}`,
          next: "1",
        }),
        record(
          [1, "22"],
          [3, "0001"],
          [7, "0000"],
          [11, "REED, AND THE REST"],
          [64, "INV-2026-001"],
          [99, "KREDBEBB"],
          [126, "1"],
          [128, "0"],
        ),
        record(
          [1, "23"],
          [3, "0001"],
          [7, "0000"],
          [11, "BE71096123456769"],
          [45, "EUR"],
          [48, "JAN JANSSENS"],
          [83, "OF IT"],
          [126, "0"],
          [128, "0"],
        ),
      ),
    );
    expect(read!.lines).toMatchObject([
      {
        amountMinor: -7500,
        description:
          "INVOICE 2026-001 FOR THE WORK DONE IN DECEMBER, AS AGREED, AND THE REST OF IT",
        counterparty: "JAN JANSSENS",
        counterpartyAccount: "BE71096123456769",
        reference: "INV-2026-001",
        raw: { "Customer reference": "INV-2026-001", "Counterparty BIC": "KREDBEBB" },
      },
    ]);
  });

  it("names the counterparty from an information record when the movement doesn't", () => {
    const [read] = parseCoda(
      statement(
        0,
        -1000,
        movement({ sequence: "0001", cents: -1000, communication: "1101000000000101", link: "1" }),
        record(
          [1, "31"],
          [3, "0001"],
          [7, "0000"],
          [11, "REF0001"],
          [32, "00150000"],
          [40, "1"],
          [41, "001"],
          [44, "ELECTRABEL NV"],
          [126, "1"],
          [128, "0"],
        ),
        record(
          [1, "32"],
          [3, "0001"],
          [7, "0000"],
          [11, "SIMON BOLIVARLAAN 34"],
          [46, "1000 BRUSSEL"],
          [126, "0"],
          [128, "0"],
        ),
      ),
    );
    expect(read!.lines).toMatchObject([
      {
        description: "ELECTRABEL NV",
        counterparty: "ELECTRABEL NV",
        reference: "+++000/0000/00101+++",
        raw: { Information: "ELECTRABEL NV SIMON BOLIVARLAAN 34 1000 BRUSSEL" },
      },
    ]);
  });

  it("gives a globalised movement's details, not their total", () => {
    const [read] = parseCoda(
      statement(
        100000,
        69000,
        movement({ sequence: "0001", cents: -1000, communication: "0BEFORE" }),
        movement({
          sequence: "0002",
          cents: -30000,
          code: "10150000",
          communication: "0WAGES",
          globalisation: "1",
        }),
        movement({
          sequence: "0002",
          detail: "0001",
          reference: "REF0002",
          cents: -10000,
          code: "50150000",
          communication: "0WAGE ADA",
        }),
        movement({
          sequence: "0002",
          detail: "0002",
          reference: "REF0002",
          cents: -20000,
          code: "50150000",
          communication: "0WAGE BOB",
          globalisation: "1",
        }),
      ),
    );
    expect(
      read!.lines.map((line) => [line.description, line.amountMinor, line.externalId]),
    ).toEqual([
      ["BEFORE", -1000, "REF0001"],
      ["WAGE ADA", -10000, "REF0002/0001"],
      ["WAGE BOB", -20000, "REF0002/0002"],
    ]);
    const moved = read!.lines.reduce((sum, line) => sum + line.amountMinor, 0);
    expect(read!.openingMinor! + moved).toBe(read!.closingMinor);
  });

  it("counts only the last level of details that have details", () => {
    const [read] = parseCoda(
      statement(
        0,
        30000,
        movement({ sequence: "0001", cents: 30000, code: "20150000", communication: "0TOTAL" }),
        movement({ sequence: "0001", detail: "0001", cents: 10000, code: "60150000" }),
        movement({ sequence: "0001", detail: "0002", cents: 20000, code: "70150000" }),
        movement({ sequence: "0001", detail: "0003", cents: 15000, code: "90150000" }),
        movement({ sequence: "0001", detail: "0004", cents: 5000, code: "90150000" }),
      ),
    );
    expect(read!.lines.map((line) => line.amountMinor)).toEqual([10000, 15000, 5000]);
  });

  it("keeps the movement when its details don't add up to it", () => {
    const [read] = parseCoda(
      statement(
        0,
        -5000,
        movement({ sequence: "0001", cents: -5000, code: "30150000", communication: "0TRANSFER" }),
        movement({ sequence: "0001", detail: "0001", cents: -150, code: "80150000" }),
      ),
    );
    expect(read!.lines).toMatchObject([{ description: "TRANSFER", amountMinor: -5000 }]);
  });

  it("makes an IBAN of a Belgian account number, and has no line for a free message", () => {
    const [read] = parseCoda(
      [
        header,
        record(
          [1, "1"],
          [2, "0"],
          [3, "001"],
          [6, "539007547034"],
          [19, "EUR"],
          [23, "BE"],
          [43, "1"],
          [44, figures(1234)],
          [59, "300126"],
          [126, "001"],
        ),
        record([1, "4"], [3, "0001"], [7, "0000"], [33, "OUR OFFICES CLOSE ON MONDAY"], [128, "0"]),
        newBalance(-1234),
        trailer,
      ].join("\n"),
    );
    expect(read).toEqual({
      iban: "BE68539007547034",
      currency: "EUR",
      holder: null,
      openingMinor: -1234,
      closingMinor: -1234,
      lines: [],
    });
  });

  it("reads every statement of a file", () => {
    const first = statement(0, 100, movement({ sequence: "0001", cents: 100 }));
    const second = statement(100, 300, movement({ sequence: "0001", cents: 200 }));
    const read = parseCoda(`${first}\r\n${second}\r\n`);
    expect(read.map((each) => each.lines.map((line) => line.amountMinor))).toEqual([[100], [200]]);
  });

  it("says what is wrong with a file it can't read", () => {
    const moved = movement({ sequence: "0001", cents: 100 });
    expect(() => parseCoda("")).toThrow("This file holds no CODA statement.");
    expect(() => parseCoda([header, oldBalance(0), moved].join("\n"))).toThrow(
      "This CODA file ends before its statement does.",
    );
    expect(() => parseCoda([oldBalance(0), trailer].join("\n"))).toThrow(
      "Line 1 of this CODA file comes before its statement's header.",
    );
    expect(() => parseCoda([header, header].join("\n"))).toThrow(
      "Line 2 of this CODA file starts a statement before the last one ended.",
    );
    expect(() => parseCoda([header, `${oldBalance(0)}X`].join("\n"))).toThrow(
      "Line 2 of this CODA file is longer than a record's 128 characters.",
    );
    expect(() => parseCoda([header, oldBalance(0), record([1, "22"])].join("\n"))).toThrow(
      "Line 3 of this CODA file continues a movement that isn't there.",
    );
    expect(() => parseCoda([header, record([1, "7"])].join("\n"))).toThrow(
      "Line 2 of this CODA file isn't a record CODA has.",
    );
    const garbled = record([1, "21"], [32, "0"], [33, "00000000000X000"], [116, "310126"]);
    expect(() => parseCoda([header, oldBalance(0), garbled].join("\n"))).toThrow(
      "Line 3 of this CODA file has an amount that isn't a number.",
    );
    const undated = record(
      [1, "21"],
      [32, "0"],
      [33, figures(100)],
      [48, "000000"],
      [116, "999999"],
    );
    expect(() => parseCoda([header, oldBalance(0), undated].join("\n"))).toThrow(
      "Line 3 of this CODA file has a movement without a date.",
    );
  });

  it("reads foreign accounts, in the decimals their currency has", () => {
    const balance = (structure: string, number: string, currency: string) =>
      record(
        [1, "1"],
        [2, structure],
        [6, number],
        [40, currency],
        [43, "0"],
        [44, "000000001234000"],
      );
    const read = (old: string) => parseCoda([header, old, trailer].join("\n"))[0];
    expect(read(balance("3", "NL91ABNA0417164300", "JPY"))).toMatchObject({
      iban: "NL91ABNA0417164300",
      currency: "JPY",
      openingMinor: 1234,
      closingMinor: null,
    });
    expect(read(balance("1", "123456", "eur"))).toMatchObject({
      iban: null,
      currency: null,
      openingMinor: 123400,
    });
  });

  it("adds free information to the movement it follows", () => {
    const [read] = parseCoda(
      statement(
        0,
        300,
        movement({ sequence: "0001", cents: 100 }),
        movement({ sequence: "0002", cents: 200 }),
        record([1, "31"], [3, "0002"], [40, "0"], [41, "FREE"]),
        record([1, "33"], [3, "0002"], [11, "WORDS"]),
      ),
    );
    expect(read!.lines.map((line) => line.description)).toEqual(["", expect.any(String)]);
    expect(read!.lines[1]!.raw).toMatchObject({ Information: "FREE WORDS" });
  });

  it("knows a missing movement from a record that doesn't exist", () => {
    const third = (kind: string, ...before: string[]) =>
      parseCoda([header, oldBalance(0), ...before, record([1, kind])].join("\n"));
    expect(() => third("34")).toThrow("continues a movement that isn't there");
    expect(() => third("24")).toThrow("isn't a record CODA has");
    expect(() => third("34", movement({ sequence: "0001", cents: 1 }))).toThrow(
      "isn't a record CODA has",
    );
  });

  it("starts each statement in the decimals and movements of its own", () => {
    const moved = movement({ sequence: "0001", cents: 100 });
    const yen = oldBalance(0).replace("EUR", "JPY");
    const read = parseCoda([header, yen, moved, trailer, header, moved, trailer].join("\n"));
    expect(read.map((each) => each.lines.map((line) => line.amountMinor))).toEqual([[1], [100]]);
    expect(() => parseCoda([header, moved, trailer, header, record([1, "22"])].join("\n"))).toThrow(
      "Line 5 of this CODA file continues a movement that isn't there.",
    );
  });
});
