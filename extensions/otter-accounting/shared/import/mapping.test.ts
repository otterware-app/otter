import * as S from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { importLineSchema } from "@otter/contracts/accounting";

import { columnNames, guessMapping, mapRows, parseAmount, parseDate } from "./mapping.ts";
import { readDelimited } from "./table.ts";
const readImportLine = S.decodeUnknownSync(importLineSchema);

function read(text: string) {
  const rows = readDelimited(text);
  const mapping = guessMapping(rows);
  return { rows, mapping, ...mapRows(rows, mapping, 2) };
}

describe("a bank's export", () => {
  it("reads N26's", () => {
    const { mapping, lines, skipped } = read(
      [
        '"Booking Date","Value Date","Partner Name","Partner Iban",Type,"Payment Reference","Account Name","Amount (EUR)","Original Amount","Original Currency","Exchange Rate"',
        '2026-01-02,2026-01-02,"Bäckerei Schmidt",,Presentment,,"Main Account",-4.5,,,',
        '2026-01-03,2026-01-04,"ACME GmbH",DE89370400440532013000,"Credit Transfer","Salary, January","Main Account",2500.00,,,',
      ].join("\n"),
    );
    expect(mapping).toEqual({
      headerRow: 0,
      columns: {
        bookedOn: 0,
        valueOn: 1,
        amount: 7,
        description: 5,
        counterparty: 2,
        counterpartyAccount: 3,
      },
      dateFormat: "ymd",
      decimal: ".",
      invert: false,
    });
    expect(skipped).toEqual([]);
    expect(lines).toMatchObject([
      {
        bookedOn: "2026-01-02",
        amountMinor: -450,
        description: "Bäckerei Schmidt",
        counterparty: "Bäckerei Schmidt",
        counterpartyAccount: null,
      },
      {
        bookedOn: "2026-01-03",
        valueOn: "2026-01-04",
        amountMinor: 250000,
        description: "Salary, January",
        counterpartyAccount: "DE89370400440532013000",
      },
    ]);
    expect(lines[1]!.raw).toMatchObject({ "Amount (EUR)": "2500.00", Type: "Credit Transfer" });
  });

  it("reads Belfius's, under its preamble", () => {
    const { mapping, lines, skipped } = read(
      [
        "Boekingsdatum vanaf;01/01/2026",
        "Boekingsdatum tot en met;31/01/2026",
        "Bedrag vanaf;",
        "Laatste saldo;1.862,50 EUR",
        "Datum/uur van het laatste saldo;31/01/2026 08:00:00",
        ";",
        "Rekening;Boekingsdatum;Rekeninguittrekselnummer;Transactienummer;Rekening tegenpartij;Naam tegenpartij bevat;Straat en nummer;Postcode en plaats;Transactie;Valutadatum;Bedrag;Devies;BIC;Landcode;Mededelingen",
        "BE68 5390 0754 7034;02/01/2026;00001;00001;BE71 0961 2345 6769;JAN JANSSENS;KERKSTRAAT 1;9000 GENT;OVERSCHRIJVING NAAR BE71 0961 2345 6769 JAN JANSSENS Huur januari REF. : 090403321H2 VAL. 02-01;02/01/2026;-1.250,00;EUR;GKCCBEBB;BE;Huur januari",
        "BE68 5390 0754 7034;15/01/2026;00001;00002;;;;;AANKOOP BANCONTACT MET KAART NR 6703 1234 5678 9012 OP 14/01 OM 12:34 COLRUYT GENT BE 62,37 EUR;14/01/2026;-62,37;EUR;;;",
      ].join("\r\n"),
    );
    expect(mapping).toEqual({
      headerRow: 5,
      columns: {
        bookedOn: 1,
        valueOn: 9,
        amount: 10,
        description: 8,
        counterparty: 5,
        counterpartyAccount: 4,
      },
      dateFormat: "dmy",
      decimal: ",",
      invert: false,
    });
    expect(skipped).toEqual([]);
    expect(lines).toMatchObject([
      {
        bookedOn: "2026-01-02",
        valueOn: "2026-01-02",
        amountMinor: -125000,
        counterparty: "JAN JANSSENS",
        counterpartyAccount: "BE71096123456769",
      },
      {
        bookedOn: "2026-01-15",
        valueOn: "2026-01-14",
        amountMinor: -6237,
        description:
          "AANKOOP BANCONTACT MET KAART NR 6703 1234 5678 9012 OP 14/01 OM 12:34 COLRUYT GENT BE 62,37 EUR",
        counterparty: null,
      },
    ]);
  });

  it("reads KBC's, whose Valuta is the value date and whose amount comes three ways", () => {
    const { mapping, lines } = read(
      [
        "Rekeningnummer;Rubrieknaam;Naam;Munt;Afschriftnummer;Datum;Omschrijving;Valuta;Bedrag;Saldo;credit;debet;rekeningnummer tegenpartij;BIC tegenpartij;Naam tegenpartij;Adres tegenpartij;gestructureerde mededeling;Vrije mededeling",
        "BE68539007547034;;JANSSENS JAN;EUR;2026001;05/01/2026;EUROPESE OVERSCHRIJVING NAAR ELECTRABEL;05/01/2026;-89,90;1910,10;;-89,90;BE71096123456769;GEBABEBB;ELECTRABEL;SIMON BOLIVARLAAN 34 1000 BRUSSEL;123/4567/89002;",
        "BE68539007547034;;JANSSENS JAN;EUR;2026001;06/01/2026;LOON JANUARI;06/01/2026;2.500,00;4410,10;2.500,00;;BE02123456789012;KREDBEBB;ACME NV;;;LOON JANUARI",
      ].join("\n"),
    );
    expect(mapping).toEqual({
      headerRow: 0,
      columns: {
        bookedOn: 5,
        valueOn: 7,
        amount: 8,
        description: 6,
        counterparty: 14,
        counterpartyAccount: 12,
        reference: 16,
      },
      dateFormat: "dmy",
      decimal: ",",
      invert: false,
    });
    expect(lines).toMatchObject([
      {
        bookedOn: "2026-01-05",
        amountMinor: -8990,
        counterparty: "ELECTRABEL",
        reference: "123/4567/89002",
      },
      { bookedOn: "2026-01-06", amountMinor: 250000, counterparty: "ACME NV", reference: null },
    ]);
  });

  it("reads Revolut's, and says which lines aren't booked yet", () => {
    const { mapping, lines, skipped } = read(
      [
        "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
        "CARD_PAYMENT,Current,2026-01-10 09:15:02,2026-01-11 03:22:45,Spotify,-9.99,0.00,EUR,COMPLETED,490.01",
        "TOPUP,Current,2026-01-12 18:00:00,2026-01-12 18:00:03,Top-Up by *1234,200.00,0.00,EUR,COMPLETED,690.01",
        "CARD_PAYMENT,Current,2026-01-13 12:00:00,,Uber,-14.20,0.00,EUR,PENDING,675.81",
      ].join("\n"),
    );
    expect(mapping).toEqual({
      headerRow: 0,
      columns: { bookedOn: 3, amount: 5, description: 4 },
      dateFormat: "ymd",
      decimal: ".",
      invert: false,
    });
    expect(lines).toMatchObject([
      { bookedOn: "2026-01-11", amountMinor: -999, description: "Spotify" },
      { bookedOn: "2026-01-12", amountMinor: 20000, description: "Top-Up by *1234" },
    ]);
    expect(skipped).toEqual([{ row: 3, reason: "No date." }]);
  });

  it("reads ING Belgium's, in French", () => {
    const { mapping, lines } = read(
      [
        "Numéro de compte;Nom du compte;Compte partie adverse;Numéro de mouvement;Date comptable;Date valeur;Montant;Devise;Libellés;Détails du mouvement;Message",
        "BE68 5390 0754 7034;Compte à vue;BE71 0961 2345 6769;0012;20/01/2026;19/01/2026;-45,00;EUR;Virement européen;Vers: PROXIMUS;Facture 123",
      ].join("\n"),
    );
    expect(mapping).toEqual({
      headerRow: 0,
      columns: { bookedOn: 4, valueOn: 5, amount: 6, description: 8, counterpartyAccount: 2 },
      dateFormat: "dmy",
      decimal: ",",
      invert: false,
    });
    expect(lines).toMatchObject([
      {
        bookedOn: "2026-01-20",
        valueOn: "2026-01-19",
        amountMinor: -4500,
        description: "Virement européen",
        counterpartyAccount: "BE71096123456769",
      },
    ]);
  });

  it("reads money out and money in from their own columns, and passes over the totals", () => {
    const { mapping, lines, skipped } = read(
      [
        "Date,Description,Debit,Credit",
        "01/31/2026,Coffee,3.50,",
        "02/01/2026,Refund,,12.00",
        "02/02/2026,Fee,-1.00,",
        ",Total,4.50,12.00",
      ].join("\n"),
    );
    expect(mapping).toEqual({
      headerRow: 0,
      columns: { bookedOn: 0, debit: 2, credit: 3, description: 1 },
      dateFormat: "mdy",
      decimal: ".",
      invert: false,
    });
    expect(lines.map((line) => [line.bookedOn, line.amountMinor])).toEqual([
      ["2026-01-31", -350],
      ["2026-02-01", 1200],
      ["2026-02-02", -100],
    ]);
    expect(skipped).toEqual([]);
  });

  it("guesses a table with no header from its data", () => {
    const { rows, mapping, lines } = read("31.01.2026;Bakkerij;-4,50\n30.01.2026;Loon;2.100,00");
    expect(mapping).toEqual({
      headerRow: -1,
      columns: { bookedOn: 0, description: 1, amount: 2 },
      dateFormat: "dmy",
      decimal: ",",
      invert: false,
    });
    expect(columnNames(rows, mapping)).toEqual(["Column A", "Column B", "Column C"]);
    expect(lines).toMatchObject([
      { bookedOn: "2026-01-31", amountMinor: -450, raw: { "Column B": "Bakkerij" } },
      { bookedOn: "2026-01-30", amountMinor: 210000 },
    ]);
  });
});

describe("mapRows", () => {
  const mapping = {
    headerRow: 0,
    columns: { bookedOn: 0, amount: 1, description: 2 },
    dateFormat: "dmy",
    decimal: ",",
    invert: false,
  } as const;

  it("says why it skipped a row it can't read", () => {
    const rows = [
      ["Date", "Amount", "Text"],
      ["31/02/2026", "1,00", "No such day"],
      ["31/01/2026", "", "Nothing moved"],
      ["31/01/2026", "12.50", "A decimal point"],
      ["", "", "A footer"],
      ["31/01/2026", "1,00", "Fine"],
    ];
    const { lines, skipped } = mapRows(rows, mapping, 2);
    expect(lines).toHaveLength(1);
    expect(skipped).toEqual([
      { row: 1, reason: "The date “31/02/2026” can't be read." },
      { row: 2, reason: "No amount." },
      { row: 3, reason: "The amount “12.50” can't be read." },
    ]);
  });

  it("flips every sign for a file that writes money out as positive", () => {
    const rows = [
      ["Date", "Amount", "Text"],
      ["31/01/2026", "12,50", "Card"],
      ["31/01/2026", "-3,00", "Refund"],
      ["31/01/2026", "0,00", "Nothing"],
    ];
    const { lines } = mapRows(rows, { ...mapping, invert: true }, 2);
    expect(lines.map((line) => line.amountMinor)).toEqual([-1250, 300, 0]);
  });

  it("cuts what is longer than the ledger takes", () => {
    const rows = [
      ["Date", "Amount", "Text", "Account", "N".repeat(300)],
      ["31/01/2026", "1,00", "x".repeat(3000), "BE71 0961 2345 6769 ".repeat(8), "y"],
    ];
    const { lines } = mapRows(
      rows,
      { ...mapping, columns: { ...mapping.columns, counterpartyAccount: 3 } },
      2,
    );
    expect(lines[0]!.description).toHaveLength(1000);
    expect(lines[0]!.counterpartyAccount).toHaveLength(64);
    expect(lines[0]!.raw!.Text).toHaveLength(2000);
    expect(() => readImportLine(lines[0])).not.toThrow();
  });

  it("uses the currency's own minor unit", () => {
    const rows = [["31/01/2026", "1.500", "Yen"]];
    expect(mapRows(rows, { ...mapping, headerRow: -1 }, 0).lines[0]!.amountMinor).toBe(1500);
  });
});

describe("columnNames", () => {
  it("names the columns the header leaves out, and tells apart those it names twice", () => {
    const rows = [
      ["Date", "", "Amount", "Amount"],
      ["31/01/2026", "x", "1", "2", "3"],
    ];
    expect(columnNames(rows, { ...guessMapping(rows), headerRow: 0 })).toEqual([
      "Date",
      "Column B",
      "Amount",
      "Amount (2)",
      "Column E",
    ]);
  });
});

describe("parseAmount", () => {
  it("reads the ways banks write an amount", () => {
    expect(parseAmount("1.234,56", ",", 2)).toBe(123456);
    expect(parseAmount("1,234.56", ".", 2)).toBe(123456);
    expect(parseAmount("-12,5", ",", 2)).toBe(-1250);
    expect(parseAmount("(12.50)", ".", 2)).toBe(-1250);
    expect(parseAmount("12.50-", ".", 2)).toBe(-1250);
    expect(parseAmount("−12.50", ".", 2)).toBe(-1250);
    expect(parseAmount("€ 12,50", ",", 2)).toBe(1250);
    expect(parseAmount("12,50 EUR", ",", 2)).toBe(1250);
    expect(parseAmount("+12.50", ".", 2)).toBe(1250);
    expect(parseAmount("1 234,56", ",", 2)).toBe(123456);
    expect(parseAmount("1'234.56", ".", 2)).toBe(123456);
    expect(parseAmount("1.234.567", ",", 2)).toBe(123456700);
    expect(parseAmount(",5", ",", 2)).toBe(50);
    expect(parseAmount("42", ".", 2)).toBe(4200);
    expect(parseAmount("-0,00", ",", 2)).toBe(0);
  });

  it("counts digits rather than multiplying floats", () => {
    expect(parseAmount("0.29", ".", 2)).toBe(29);
    expect(parseAmount("1.15", ".", 2)).toBe(115);
    expect(parseAmount("1.005", ".", 2)).toBe(101);
    expect(parseAmount("-1.005", ".", 2)).toBe(-101);
    expect(parseAmount("12.340000000000002", ".", 2)).toBe(1234);
    expect(parseAmount("12.5", ".", 0)).toBe(13);
    expect(parseAmount("1.5", ".", 3)).toBe(1500);
  });

  it("refuses what isn't an amount", () => {
    expect(parseAmount("", ".", 2)).toBeNull();
    expect(parseAmount("-", ".", 2)).toBeNull();
    expect(parseAmount("Total", ".", 2)).toBeNull();
    expect(parseAmount("12.50", ",", 2)).toBeNull();
    expect(parseAmount("1,23,456", ".", 2)).toBeNull();
    expect(parseAmount("1.2.3", ".", 2)).toBeNull();
    expect(parseAmount("31/01/2026", ".", 2)).toBeNull();
    expect(parseAmount("99999999999999999", ".", 2)).toBeNull();
  });
});

describe("parseDate", () => {
  it("reads the ways banks write a day", () => {
    expect(parseDate("2026-01-31", "ymd")).toBe("2026-01-31");
    expect(parseDate("31/01/2026", "dmy")).toBe("2026-01-31");
    expect(parseDate("31.01.26", "dmy")).toBe("2026-01-31");
    expect(parseDate("01/31/2026", "mdy")).toBe("2026-01-31");
    expect(parseDate("20260131", "ymd")).toBe("2026-01-31");
    expect(parseDate("31012026", "dmy")).toBe("2026-01-31");
    expect(parseDate("2026-01-31T10:00:00Z", "ymd")).toBe("2026-01-31");
    expect(parseDate("31-01-2026 10:22", "dmy")).toBe("2026-01-31");
    expect(parseDate("1/2/2026", "dmy")).toBe("2026-02-01");
    expect(parseDate("1/2/2026", "mdy")).toBe("2026-01-02");
    expect(parseDate("26-01-31", "ymd")).toBe("2026-01-31");
    expect(parseDate("31.12.99", "dmy")).toBe("1999-12-31");
    expect(parseDate("2026/01/31", "dmy")).toBe("2026-01-31");
    expect(parseDate("29/02/2024", "dmy")).toBe("2024-02-29");
  });

  it("refuses a day that doesn't exist", () => {
    expect(parseDate("", "dmy")).toBeNull();
    expect(parseDate("Total", "dmy")).toBeNull();
    expect(parseDate("31/02/2026", "dmy")).toBeNull();
    expect(parseDate("29/02/2026", "dmy")).toBeNull();
    expect(parseDate("31/01/2026", "mdy")).toBeNull();
    expect(parseDate("2026-13-01", "ymd")).toBeNull();
    expect(parseDate("00/00/0000", "dmy")).toBeNull();
    expect(parseDate("20260131", "dmy")).toBeNull();
    expect(parseDate("12,50", "dmy")).toBeNull();
  });
});
