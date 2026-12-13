import { minorSchema, daySchema } from "@otter/contracts/accounting";
import type { Account } from "../../shared/api";
import { editableMoney, parseMoney } from "../../shared/money";

export function entryAccount<T extends Pick<Account, "id" | "kind">>(
  accounts: T[],
  selected: string | null,
) {
  if (selected !== null) return accounts.find((account) => account.id === selected);
  return accounts.find((account) => account.kind === "cash") ?? accounts[0];
}

export function entryFacts(
  account: Pick<Account, "id" | "currency">,
  fields: { amount: string; description: string; day: string; out: boolean },
) {
  const minor = parseMoney(fields.amount, account.currency);
  const description = fields.description.trim();
  if (
    !description ||
    !minor ||
    !minorSchema.safeParse(minor).success ||
    !daySchema.safeParse(fields.day).success
  )
    return null;
  return {
    accountId: account.id,
    amountMinor: (fields.out ? -1 : 1) * Math.abs(minor),
    bookedOn: fields.day,
    description,
  };
}

export function openingBalance(account: Pick<Account, "openingMinor" | "currency">) {
  return (
    (account.openingMinor < 0 ? "-" : "") + editableMoney(account.openingMinor, account.currency)
  );
}
