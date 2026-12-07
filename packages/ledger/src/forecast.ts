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
  return found.sort(({ recurring: a }, { recurring: b }) =>
    a.nextOn < b.nextOn ? -1 : a.nextOn > b.nextOn ? 1 : 0,
  );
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
  const monthEnd = addDays(addMonths(`${today.slice(0, 8)}01`, 1), -1);
  const open = new Map(accounts.filter((a) => !a.archived).map((a) => [a.id, a]));
  const series = detect(lines, today, off).filter((s) => open.has(s.recurring.accountId));

  const coming: Coming[] = [];
  for (const { recurring: s, transfer } of series) {
    if (s.off) continue;
    const step = CADENCES.find((c) => c.cadence === s.cadence)!.next;
    // What was due and hasn't come is expected still, once, now.
    if (s.late) coming.push(occurrence(s, transfer, today, true));
    for (let on = s.nextOn; on <= until; on = step(on))
      if (on >= today) coming.push(occurrence(s, transfer, on, false));
  }
  // Within a day, what goes out before what comes in: the careful order.
  coming.sort(
    ({ item: a }, { item: b }) =>
      (a.on < b.on ? -1 : a.on > b.on ? 1 : 0) ||
      Number(b.late) - Number(a.late) ||
      a.amountMinor - b.amountMinor,
  );

  const running = new Map<string, number>();
  const forecasts = new Map<string, AccountForecast>();
  const expected: Expected[] = [];
  for (const { item } of coming) {
    const account = open.get(item.accountId)!;
    const balance = (running.get(account.id) ?? account.balanceMinor) + item.amountMinor;
    running.set(account.id, balance);
    expected.push({ ...item, balanceMinor: balance });
    const forecast =
      forecasts.get(account.id) ??
      ({
        accountId: account.id,
        currency: account.currency,
        balanceMinor: account.balanceMinor,
        lowestMinor: account.balanceMinor,
        lowestOn: today,
        shortOn: null,
        payday: null,
        leftMinor: null,
      } satisfies AccountForecast);
    if (balance < forecast.lowestMinor) {
      forecast.lowestMinor = balance;
      forecast.lowestOn = item.on;
    }
    // A card's balance is what's owed on it: below zero is its ordinary state.
    if (balance < 0 && item.amountMinor < 0 && !forecast.shortOn && account.kind !== "card")
      forecast.shortOn = item.on;
    forecasts.set(account.id, forecast);
  }
  for (const forecast of forecasts.values()) {
    const here = coming.filter(({ item }) => item.accountId === forecast.accountId);
    const pay = here
      .filter(({ income }) => income)
      .sort((a, b) => b.item.amountMinor - a.item.amountMinor)[0];
    if (!pay) continue;
    const first = here.find(({ item }) => item.recurringId === pay.item.recurringId)!.item;
    forecast.payday = { on: first.on, name: first.name, amountMinor: first.amountMinor };
    forecast.leftMinor =
      forecast.balanceMinor +
      here
        .filter(({ item }) => item.on < first.on)
        .reduce((sum, { item }) => sum + item.amountMinor, 0);
  }

  const month = new Map<string, Forecast["month"][number]>();
  const monthOf = (currency: string) => {
    const found = month.get(currency) ?? {
      currency,
      seenInMinor: 0,
      seenOutMinor: 0,
      expectedInMinor: 0,
      expectedOutMinor: 0,
    };
    month.set(currency, found);
    return found;
  };
  const count = (currency: string, amount: number, seen: boolean) => {
    const of = monthOf(currency);
    if (amount > 0) {
      of.expectedInMinor += amount;
      if (seen) of.seenInMinor += amount;
    } else {
      of.expectedOutMinor += amount;
      if (seen) of.seenOutMinor += amount;
    }
  };
  for (const { recurring: s, transfer, lines: of } of series) {
    if (s.off || transfer) continue;
    for (const line of of)
      if (line.bookedOn.slice(0, 7) === today.slice(0, 7))
        count(s.currency, line.amountMinor, true);
    for (const { item } of coming)
      if (item.recurringId === s.id && item.on <= monthEnd)
        count(s.currency, item.amountMinor, false);
  }

  return {
    today,
    until,
    recurring: series.map((s) => s.recurring),
    expected,
    accounts: [...forecasts.values()],
    month: [...month.values()],
  };
}
