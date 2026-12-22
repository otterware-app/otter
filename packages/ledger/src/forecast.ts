import type { Mutable } from "effect/Types";
import type {
  Account,
  AccountForecast,
  Cadence,
  Expected,
  Forecast,
  Recurring,
} from "@otter/contracts/accounting";

/** A booked entry, as much of it as says whether it recurs. `transferTo`: the account of the side it's paired with. */
export type ForecastLine = {
  id: string;
  accountId: string;
  bookedOn: string;
  amountMinor: number;
  currency: string;
  description: string;
  counterparty: string | null;
  merchant: string | null;
  categoryId: string | null;
  transferTo: string | null;
};

const DAY = 86_400_000;
const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
const iso = (at: number) => new Date(at).toISOString().slice(0, 10);
const addDays = (day: string, n: number) => iso(ms(day) + n * DAY);
const compareDays = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const daysBetween = (from: string, to: string) => Math.round((ms(to) - ms(from)) / DAY);

/** The same day of a later month, or that month's last when it has no such day. */
function addMonths(day: string, n: number): string {
  const [year, month, of] = day.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(year, month - 1 + n + 1, 0)).getUTCDate();
  return iso(Date.UTC(year, month - 1 + n, Math.min(of, last)));
}

/** A rhythm, how far a gap may stray from it, and how many times it must be seen to count. */
const CADENCES: readonly {
  cadence: Cadence;
  days: number;
  slack: number;
  least: number;
  next: (day: string) => string;
}[] = [
  { cadence: "weekly", days: 7, slack: 2, least: 4, next: (day) => addDays(day, 7) },
  { cadence: "biweekly", days: 14, slack: 3, least: 3, next: (day) => addDays(day, 14) },
  { cadence: "monthly", days: 30.4, slack: 5, least: 3, next: (day) => addMonths(day, 1) },
  { cadence: "quarterly", days: 91.3, slack: 10, least: 3, next: (day) => addMonths(day, 3) },
  { cadence: "yearly", days: 365.25, slack: 15, least: 2, next: (day) => addMonths(day, 12) },
];

const median = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};

/** The rhythm the lines keep (oldest first), if three gaps in four keep it and it hasn't stopped. */
function rhythm(lines: readonly ForecastLine[], today: string) {
  if (lines.length < 2) return null;
  const gaps = lines.slice(1).map((line, i) => daysBetween(lines[i]!.bookedOn, line.bookedOn));
  const usual = median(gaps);
  const found = CADENCES.find((c) => Math.abs(usual - c.days) <= c.slack);
  if (!found || lines.length < found.least) return null;
  const kept = gaps.filter((gap) => Math.abs(gap - found.days) <= found.slack).length;
  if (kept / gaps.length < 0.75) return null;
  // Twice a year apart says little: only when it was the same bill, give or take a tenth.
  if (lines.length === 2) {
    const [a, b] = lines.map((line) => Math.abs(line.amountMinor)) as [number, number];
    if (Math.abs(a - b) > Math.max(a, b) / 10) return null;
  }
  const since = daysBetween(lines.at(-1)!.bookedOn, today);
  return since <= found.days * 1.6 + found.slack ? found : null;
}

/** Who a line is with, as the bank says it: the counterparty, else its description's first two words. */
function payee(line: ForecastLine): string | null {
  const words = (line.counterparty ?? line.description)
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((word) => word.length > 2);
  return (line.counterparty ? words.join(" ") : words.slice(0, 2).join(" ")) || null;
}

/** A short, stable name for a series (cyrb53). */
function idOf(key: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `r${(4294967296 * (2097151 & b) + (a >>> 0)).toString(16)}`;
}

type Series = { recurring: Recurring; transfer: boolean; lines: readonly ForecastLine[] };

/**
 * What recurs in the ledger. Lines are grouped by account, direction and payee; a group that
 * keeps one rhythm is one series, whatever its amounts (a subscription whose price went up).
 * One that doesn't is looked at an amount at a time (a salary among the same employer's
 * reimbursements).
 */
function detect(lines: readonly ForecastLine[], today: string, off: ReadonlySet<string>): Series[] {
  const groups = new Map<string, ForecastLine[]>();
  for (const line of lines) {
    const who = payee(line);
    if (!who || line.amountMinor === 0) continue;
    const key = `${line.accountId}|${line.amountMinor < 0 ? "out" : "in"}|${who}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const found: Series[] = [];
  const add = (key: string, of: readonly ForecastLine[]) => {
    const kept = rhythm(of, today);
    if (!kept) return false;
    const last = of.at(-1)!;
    const recent = of.slice(-3).map((line) => line.amountMinor);
    // The same twice running is its price now, whatever it was before.
    const varies = of.at(-2)!.amountMinor !== last.amountMinor;
    const nextOn = kept.next(last.bookedOn);
    const moved = of.filter((line) => line.transferTo);
    const transfer = moved.length * 2 > of.length;
    found.push({
      recurring: {
        id: idOf(key),
        accountId: last.accountId,
        name: last.merchant ?? last.counterparty ?? last.description,
        categoryId: last.categoryId,
        cadence: kept.cadence,
        amountMinor: varies ? median(recent) : last.amountMinor,
        currency: last.currency,
        varies,
        count: of.length,
        lastOn: last.bookedOn,
        lastAmountMinor: last.amountMinor,
        lastEntryId: last.id,
        nextOn,
        late: nextOn < today,
        off: off.has(idOf(key)),
        transferAccountId: transfer ? moved.at(-1)!.transferTo : null,
      },
      transfer,
      lines: of,
    });
    return true;
  };
  for (const [key, group] of groups) {
    if (add(key, group)) continue;
    const amounts = new Map<number, ForecastLine[]>();
    for (const line of group)
      amounts.set(line.amountMinor, [...(amounts.get(line.amountMinor) ?? []), line]);
    for (const [amount, of] of amounts) add(`${key}|${amount}`, of);
  }
  return found.sort((a, b) => compareDays(a.recurring.nextOn, b.recurring.nextOn));
}

type Coming = { item: Omit<Expected, "balanceMinor">; income: boolean };

const occurrence = (s: Recurring, transfer: boolean, on: string, late: boolean): Coming => ({
  item: {
    recurringId: s.id,
    accountId: s.accountId,
    name: s.name,
    on,
    amountMinor: s.amountMinor,
    currency: s.currency,
    late,
  },
  income: s.amountMinor > 0 && !transfer,
});

function occurrencesUntil(until: string, today: string, series: readonly Series[]): Coming[] {
  const coming: Coming[] = [];
  for (const { recurring, transfer } of series) {
    if (recurring.off) continue;
    const { next } = CADENCES.find((c) => c.cadence === recurring.cadence)!;
    if (recurring.late) coming.push(occurrence(recurring, transfer, today, true));
    for (let on = recurring.nextOn; on <= until; on = next(on))
      if (on >= today) coming.push(occurrence(recurring, transfer, on, false));
  }
  return coming.sort(byDayLateThenLowestAmount);
}

const byDayLateThenLowestAmount = ({ item: a }: Coming, { item: b }: Coming) =>
  compareDays(a.on, b.on) || Number(b.late) - Number(a.late) || a.amountMinor - b.amountMinor;

const untouched = (account: Account, today: string): Mutable<AccountForecast> => ({
  accountId: account.id,
  currency: account.currency,
  balanceMinor: account.balanceMinor,
  lowestMinor: account.balanceMinor,
  lowestOn: today,
  shortOn: null,
  payday: null,
  leftMinor: null,
});

function runBalances(
  coming: readonly Coming[],
  accounts: ReadonlyMap<string, Account>,
  today: string,
): { expected: Expected[]; forecasts: AccountForecast[] } {
  const balances = new Map<string, number>();
  const forecasts = new Map<string, Mutable<AccountForecast>>();
  const expected = coming.map(({ item }) => {
    const account = accounts.get(item.accountId)!;
    const balanceMinor = (balances.get(account.id) ?? account.balanceMinor) + item.amountMinor;
    balances.set(account.id, balanceMinor);
    const forecast = forecasts.get(account.id) ?? untouched(account, today);
    forecasts.set(account.id, forecast);
    if (balanceMinor < forecast.lowestMinor) {
      forecast.lowestMinor = balanceMinor;
      forecast.lowestOn = item.on;
    }
    const normallyOwes = account.kind === "card";
    if (balanceMinor < 0 && item.amountMinor < 0 && !normallyOwes) forecast.shortOn ??= item.on;
    return { ...item, balanceMinor };
  });
  return { expected, forecasts: [...forecasts.values()] };
}

function withPayday(forecast: AccountForecast, coming: readonly Coming[]): AccountForecast {
  const here = coming.filter(({ item }) => item.accountId === forecast.accountId);
  const [largestIncome] = here
    .filter(({ income }) => income)
    .sort((a, b) => b.item.amountMinor - a.item.amountMinor);
  if (!largestIncome) return forecast;
  const payday = here.find(({ item }) => item.recurringId === largestIncome.item.recurringId)!.item;
  const beforePayday = here
    .filter(({ item }) => item.on < payday.on)
    .reduce((sum, { item }) => sum + item.amountMinor, 0);
  return {
    ...forecast,
    payday: { on: payday.on, name: payday.name, amountMinor: payday.amountMinor },
    leftMinor: forecast.balanceMinor + beforePayday,
  };
}

type MonthTotal = Mutable<Forecast["month"][number]>;

const emptyMonth = (currency: string): MonthTotal => ({
  currency,
  seenInMinor: 0,
  seenOutMinor: 0,
  expectedInMinor: 0,
  expectedOutMinor: 0,
});

function monthTotals(
  series: readonly Series[],
  coming: readonly Coming[],
  today: string,
): MonthTotal[] {
  const month = today.slice(0, 7);
  const monthEnd = addDays(addMonths(`${month}-01`, 1), -1);
  const totals = new Map<string, MonthTotal>();
  const count = (currency: string, amount: number, seen: boolean) => {
    const total = totals.get(currency) ?? emptyMonth(currency);
    totals.set(currency, total);
    const seenAmount = seen ? amount : 0;
    if (amount > 0) {
      total.expectedInMinor += amount;
      total.seenInMinor += seenAmount;
    } else {
      total.expectedOutMinor += amount;
      total.seenOutMinor += seenAmount;
    }
  };
  for (const { recurring, transfer, lines } of series) {
    if (recurring.off || transfer) continue;
    lines
      .filter((line) => line.bookedOn.slice(0, 7) === month)
      .forEach((line) => count(recurring.currency, line.amountMinor, true));
    coming
      .filter(({ item }) => item.recurringId === recurring.id && item.on <= monthEnd)
      .forEach(({ item }) => count(recurring.currency, item.amountMinor, false));
  }
  return [...totals.values()];
}

/**
 * Where the workspace's money is headed, from what recurs in `lines` (booked, oldest first,
 * none after `today`): each series' occurrences until `days` from today, each account's balance
 * as they happen, and this month's recurring money seen and still to come.
 */
export function project(
  lines: readonly ForecastLine[],
  accounts: readonly Account[],
  off: ReadonlySet<string>,
  today: string,
  days: number,
): Forecast {
  const until = addDays(today, days);
  const open = new Map(accounts.filter((a) => !a.archived).map((a) => [a.id, a]));
  const series = detect(lines, today, off).filter((s) => open.has(s.recurring.accountId));
  const coming = occurrencesUntil(until, today, series);
  const { expected, forecasts } = runBalances(coming, open, today);
  return {
    today,
    until,
    recurring: series.map((s) => s.recurring),
    expected,
    accounts: forecasts.map((forecast) => withPayday(forecast, coming)),
    month: monthTotals(series, coming, today),
  };
}
