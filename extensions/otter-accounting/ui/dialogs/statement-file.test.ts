import { expect, it } from "vite-plus/test";
import { statementAccount, readFile } from "./statement-file";

it("matches an initial statement by normalized IBAN without overriding explicit choices", () => {
  const accounts = [
    { id: "first", number: "BE 123" },
    { id: "second", number: "BE-456" },
  ];
  expect(statementAccount(accounts, null, "be456")?.id).toBe("second");
  expect(statementAccount(accounts, "first", "be456")?.id).toBe("first");
  expect(statementAccount(accounts, "removed", "be456")).toBeUndefined();
  expect(statementAccount(accounts.slice(0, 1), "removed")).toBeUndefined();
  expect(statementAccount(accounts.slice(0, 1), null)?.id).toBe("first");
});

it("distinguishes statements with identical columns and rejects an unreadable file", async () => {
  const statement = (amount: string) =>
    new File([`Date,Amount\n2026-06-11,${amount}\n`], "same.csv");
  const first = await readFile(statement("2.50"));
  const second = await readFile(statement("9.00"));
  expect(first.kind).toBe("table");
  expect(second).not.toEqual(first);
  await expect(readFile(new File(["header"], "bad.csv"))).rejects.toThrow("statement");
});
