import type { EntryDetail } from "../../shared/api";
import { editableMoney, parseMoney } from "../../shared/money";
export type Part = { categoryId: string | null; amount: string; note: string };
export const MAX_PARTS = 50;

export function splitFields(
  entry: Pick<EntryDetail, "splits" | "currency" | "amountMinor" | "categoryId">,
): Part[] {
  return entry.splits.length
    ? entry.splits.map((s) => ({
        categoryId: s.categoryId,
        amount: editableMoney(s.amountMinor, entry.currency),
        note: s.note,
      }))
    : [
        {
          categoryId: entry.categoryId,
          amount: editableMoney(entry.amountMinor, entry.currency),
          note: "",
        },
        { categoryId: null, amount: "", note: "" },
      ];
}

export function splitAmounts(entry: Pick<EntryDetail, "currency" | "amountMinor">, parts: Part[]) {
  const sign = entry.amountMinor < 0 ? -1 : 1;
  const amounts = parts.map((p) => parseMoney(p.amount, entry.currency));
  const total = amounts.reduce<number>((sum, a) => sum + Math.abs(a ?? 0), 0);
  const left = Math.abs(entry.amountMinor) - total;
  const valid =
    left === 0 &&
    parts.length >= 2 &&
    parts.length <= MAX_PARTS &&
    amounts.every((amount) => amount !== null && amount !== 0);
  const splits = valid
    ? parts.map((part, index) => ({
        categoryId: part.categoryId,
        amountMinor: sign * Math.abs(amounts[index]!),
        note: part.note,
      }))
    : null;
  return { left, splits };
}
