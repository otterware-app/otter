import * as S from "effect/Schema";
import { importLineSchema, type Account } from "@otter/contracts/accounting";
import { describe, expect, it } from "vite-plus/test";

import { project, type ForecastLine } from "../forecast.ts";

import { memoryLedger, memorySql } from "./sqlite.ts";
const readImportLine = S.decodeUnknownSync(importLineSchema);

const TODAY = "2026-06-10";

const account = (id: string, balanceMinor: number, kind: Account["kind"] = "bank"): Account => ({
  id,
  name: id,
  kind,
  currency: "EUR",
  institution: null,
  number: null,
  openingMinor: 0,
  archived: false,
  balanceMinor,
  entryCount: 0,
  lastBookedOn: null,
});

let n = 0;
const line = (
  bookedOn: string,
  amountMinor: number,
  description: string,
  more: Partial<ForecastLine> = {},
): ForecastLine => ({
  id: `line-${++n}`,
  accountId: "main",
  bookedOn,
  amountMinor,
  currency: "EUR",
  description,
  counterparty: null,
  merchant: null,
  categoryId: null,
  transferTo: null,
  ...more,
});

/** One a month on `day`, from January to `last`. */
const monthly = (
  day: number,
  last: number,
  amount: (month: number) => number,
  description: string,
  more: Partial<ForecastLine> = {},
) =>
  Array.from({ length: last }, (_, i) =>
    line(
      `2026-${String(i + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      amount(i + 1),
      description,
      more,
    ),
  );

const sorted = (lines: ForecastLine[]) =>
  lines.sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : a.bookedOn > b.bookedOn ? 1 : 0));

const forecast = (lines: ForecastLine[], balance = 1000_00, off: string[] = [], days = 60) =>
  project(sorted(lines), [account("main", balance)], new Set(off), TODAY, days);

describe("what recurs", () => {
  it("finds a monthly bill, expects its next ones, and follows a price that went up", () => {
    const found = forecast(monthly(3, 6, (m) => (m < 5 ? -13_49 : -15_99), "NETFLIX.COM 4482"));
    expect(found.recurring).toMatchObject([
      {
        name: "NETFLIX.COM 4482",
        cadence: "monthly",
        amountMinor: -15_99,
        varies: false,
        count: 6,
        lastOn: "2026-06-03",
        nextOn: "2026-07-03",
        late: false,
      },
    ]);
    expect(found.expected.map((e) => [e.on, e.balanceMinor])).toEqual([
      ["2026-07-03", 984_01],
      ["2026-08-03", 968_02],
    ]);
  });

  it("leaves alone what keeps no rhythm, and what stopped", () => {
    const coffee = ["01-03", "01-04", "01-19", "02-02", "02-03", "03-28", "05-30", "06-08"].map(
      (day) => line(`2026-${day}`, -4_50, "OR COFFEE BRUSSELS"),
    );
    const gym = monthly(1, 3, () => -29_00, "BASIC FIT");
    expect(forecast([...coffee, ...gym]).recurring).toEqual([]);
  });

  it("tells a salary from the same employer's reimbursements by its amount", () => {
    const acme = { counterparty: "Acme NV" };
    const found = forecast([
      ...monthly(25, 5, () => 3450_00, "Salary", acme),
      line("2026-02-11", 84_20, "Expenses", acme),
      line("2026-03-02", 312_00, "Expenses", acme),
      line("2026-05-29", 45_10, "Expenses", acme),
    ]);
    expect(found.recurring).toMatchObject([
      { amountMinor: 3450_00, count: 5, nextOn: "2026-06-25" },
    ]);
  });

  it("expects a varying bill at what it has lately been", () => {
    const amounts = [-92_10, -88_40, -101_75, -79_30, -84_00];
    const [energy] = forecast(monthly(5, 5, (m) => amounts[m - 1]!, "ENGIE ELECTRABEL")).recurring;
    expect(energy).toMatchObject({ varies: true, amountMinor: -84_00, late: true });
  });

  it("takes two bills a year apart as yearly only when they were the same bill", () => {
    const insurance = [
      line("2025-06-08", -412_00, "AG INSURANCE"),
      line("2026-06-01", -430_00, "AG INSURANCE"),
    ];
    expect(forecast(insurance, 1000_00, [], 370).recurring).toMatchObject([
      { cadence: "yearly", nextOn: "2027-06-01" },
    ]);
    const shopping = [
      line("2025-06-20", -40_00, "IKEA ANDERLECHT"),
      line("2026-06-01", -230_00, "IKEA ANDERLECHT"),
    ];
    expect(forecast(shopping).recurring).toEqual([]);
  });
});

describe("where an account is headed", () => {
  const rent = monthly(1, 6, () => -1150_00, "Rent", { counterparty: "Immo Dubois" });
  const salary = monthly(25, 5, () => 3450_00, "Salary", { counterparty: "Acme NV" });
  const phone = monthly(18, 5, () => -54_99, "PROXIMUS SA");

  it("says what is left until payday, and what the month still expects", () => {
    const found = forecast([...rent, ...salary, ...phone], 600_00);
    const [main] = found.accounts;
    expect(main).toMatchObject({
      payday: { on: "2026-06-25", name: "Acme NV", amountMinor: 3450_00 },
      leftMinor: 600_00 - 54_99,
      shortOn: null,
    });
    expect(found.month).toEqual([
      {
        currency: "EUR",
        seenInMinor: 0,
        seenOutMinor: -1150_00,
        expectedInMinor: 3450_00,
        expectedOutMinor: -1150_00 - 54_99,
      },
    ]);
  });

  it("says the day an account runs short, and counts what's late once", () => {
    // The phone bill of the 18th hasn't come by the 20th: expected still, today.
    const found = project(
      sorted([...rent, ...salary.slice(0, 4), ...phone]),
      [account("main", 40_00)],
      new Set(),
      "2026-06-20",
      30,
    );
    expect(found.expected.map((e) => [e.on, e.late, e.amountMinor])).toEqual([
      ["2026-06-20", true, -54_99],
      ["2026-07-01", false, -1150_00],
      ["2026-07-18", false, -54_99],
    ]);
    expect(found.accounts[0]).toMatchObject({
      shortOn: "2026-06-20",
      lowestMinor: 40_00 - 54_99 - 1150_00 - 54_99,
      payday: null,
    });
  });

  it("expects nothing of a series that was turned off, and never calls a card short", () => {
    const all = forecast([...rent, ...phone]);
    const off = all.recurring.find((r) => r.name === "Immo Dubois")!.id;
    const without = forecast([...rent, ...phone], 1000_00, [off]);
    expect(without.recurring.find((r) => r.id === off)).toMatchObject({ off: true });
    expect(without.expected.every((e) => e.recurringId !== off)).toBe(true);

    const card = project(
      sorted([...phone]),
      [account("main", -20_00, "card")],
      new Set(),
      TODAY,
      30,
    );
    expect(card.accounts[0]!.shortOn).toBeNull();
  });

  it("moves an account's balance by a transfer, without calling it income", () => {
    const saved = monthly(2, 6, () => 300_00, "From main account", { transferTo: "savings" });
    const found = forecast(saved);
    expect(found.recurring[0]!.transferAccountId).toBe("savings");
    expect(found.expected[0]).toMatchObject({ on: "2026-07-02", balanceMinor: 1300_00 });
    expect(found.accounts[0]!.payday).toBeNull();
    expect(found.month).toEqual([]);
  });
});

describe("in the ledger", () => {
  it("is asked of the booked lines, and turning a series off is a change that undoes", () => {
    const robin = { id: "robin", name: "Robin" };
    const ledger = memoryLedger(memorySql(), { now: () => Date.parse(`${TODAY}T09:00:00Z`) });
    ledger.run(ledger.seed("personal"));
    const main = ledger.run(
      ledger.createAccount(robin, {
        name: "Main",
        kind: "bank",
        currency: "EUR",
        institution: null,
        number: null,
        openingMinor: 500_00,
      }),
    ).data;
    ledger.run(
      ledger.importLines(robin, {
        accountId: main.id,
        name: "2026.csv",
        format: "csv",
        key: "import-2026",
        lines: monthly(3, 6, () => -15_99, "NETFLIX.COM").map((l) =>
          readImportLine({
            bookedOn: l.bookedOn,
            amountMinor: l.amountMinor,
            description: l.description,
          }),
        ),
      }),
    );
    const [netflix] = ledger.run(ledger.forecast(60)).recurring;
    expect(netflix).toMatchObject({ accountId: main.id, nextOn: "2026-07-03", off: false });
    expect(ledger.run(ledger.forecast(60)).expected[0]!.balanceMinor).toBe(500_00 - 7 * 15_99);

    const off = ledger.run(ledger.setRecurring(robin, netflix!.id, true));
    expect(ledger.run(ledger.history(1))[0]!.summary).toBe("Stopped expecting NETFLIX.COM");
    expect(ledger.run(ledger.forecast(60))).toMatchObject({
      recurring: [{ off: true }],
      expected: [],
    });
    expect(ledger.run(ledger.setRecurring(robin, netflix!.id, true)).batch).toBeNull();
    ledger.run(ledger.undo(robin, off.batch!));
    expect(ledger.run(ledger.forecast(60)).recurring[0]!.off).toBe(false);
    expect(() => ledger.run(ledger.setRecurring(robin, "no-such-series", true))).toThrow(
      "isn't there",
    );
  });
});
