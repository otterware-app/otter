import { expect, it } from "vite-plus/test";
import { entryAccount, entryFacts, openingBalance } from "../dialogs/entry-fields";
import { splitAmounts, splitFields } from "./splits";

const account = { id: "cash", currency: "EUR" };
const fields = { description: " Coffee ", amount: "-1,50", day: "2026-03-14", out: true };

it("uses the wallet as an initial guess but never silently switches an existing entry", () => {
  const accounts = [
    { kind: "bank", id: "one" },
    { kind: "cash", id: "wallet" },
  ] as const;
  expect(entryAccount([...accounts], null)?.id).toBe("wallet");
  expect(entryAccount([...accounts], "one")?.id).toBe("one");
  expect(entryAccount([...accounts], "archived")).toBeUndefined();
});

it("keeps the direction control authoritative and the edited opening balance signed", () => {
  expect(entryFacts(account, fields)).toEqual({
    accountId: "cash",
    bookedOn: fields.day,
    description: "Coffee",
    amountMinor: -150,
  });
  expect(entryFacts(account, { ...fields, out: false })?.amountMinor).toBe(150);
  expect(openingBalance({ ...account, openingMinor: -150 })).toBe("-1.50");
  expect(openingBalance({ currency: "JPY", openingMinor: -105 })).toBe("-105");
});

it.each(["", "0", "0.001", "1000000000000"])(
  "rejects an invalid or out-of-range entry amount %j",
  (amount) => {
    expect(entryFacts(account, { ...fields, amount })).toBeNull();
  },
);

it("round-trips an expense split with exact signed minor units and notes", () => {
  const entry = {
    amountMinor: -150,
    currency: "EUR",
    categoryId: null,
    splits: [
      { categoryId: "a", amountMinor: -100, note: "first" },
      { categoryId: null, amountMinor: -50, note: "second" },
    ],
  };
  const parts = splitFields(entry);
  expect(splitAmounts(entry, parts)).toEqual({ left: 0, splits: entry.splits });
  expect(
    splitAmounts({ ...entry, amountMinor: 150 }, parts).splits?.map((part) => part.amountMinor),
  ).toEqual([100, 50]);
});

it("checks currency precision, nonzero parts, the split limit and the exact sum", () => {
  const entry = { amountMinor: 100, currency: "JPY", categoryId: null, splits: [] };
  const parts = splitFields(entry);
  const other = parts[1]!;
  expect(splitAmounts(entry, parts).splits).toBeNull();
  for (const amount of ["0", "0.0", "", "12.5"])
    expect(splitAmounts(entry, [parts[0]!, { ...other, amount }]).splits).toBeNull();
  expect(splitAmounts(entry, [parts[0]!, { ...other, amount: "3" }])).toEqual({
    left: -3,
    splits: null,
  });
  expect(
    splitAmounts(
      { ...entry, amountMinor: 51 },
      Array.from({ length: 51 }, () => ({ ...other, amount: "1" })),
    ).splits,
  ).toBeNull();
});
