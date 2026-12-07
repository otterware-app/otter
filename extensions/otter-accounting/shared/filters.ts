import type { Account, Category, EntryFilter, Tab, Workspace } from "./api.ts";

/** Where the workspace is: `/accounting/<location>`, a workspace, one of its accounts or its forecast. */
export const HOME = "home";
export const FORECAST = "forecast";

export type Place = { workspace: string | null; account: string | null; forecast: boolean };

export function placeOf(location: string): Place {
  if (location === HOME) return { workspace: null, account: null, forecast: false };
  const at = location.indexOf(".");
  if (at < 0) return { workspace: location, account: null, forecast: false };
  const within = location.slice(at + 1);
  return within === FORECAST
    ? { workspace: location.slice(0, at), account: null, forecast: true }
    : { workspace: location.slice(0, at), account: within, forecast: false };
}

export const locationOf = (workspace: string, account?: string | null) =>
  account ? `${workspace}.${account}` : workspace;

/** The workspace shown: the one named, else the user's Personal one. */
export const currentWorkspace = (list: readonly Workspace[], place: Place) =>
  list.find((w) => w.id === place.workspace) ?? list.find((w) => w.kind === "personal") ?? list[0];

export const PERIODS = {
  all: "All time",
  month: "This month",
  lastMonth: "Last month",
  quarter: "Last 3 months",
  year: "This year",
} as const;
export type Period = keyof typeof PERIODS;

export type Filters = {
  q: string;
  period: Period;
  /** A category's id, "none" for what has none yet, or null for any. */
  category: string | null;
  direction: "in" | "out" | null;
  /** Only entries with no proof, and nothing said about it. */
  unproven: boolean;
  /** A tab's id: the entries on it. A place, as an account is, not one of the bar's filters. */
  tab: string | null;
  sort: NonNullable<EntryFilter["sort"]>;
};

export const NO_FILTERS: Filters = {
  q: "",
  period: "all",
  category: null,
  direction: null,
  unproven: false,
  tab: null,
  sort: "newest",
};

export const SORTS: Record<Filters["sort"], string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  highest: "Highest amount",
  lowest: "Lowest amount",
};

const day = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** Today, as the user's calendar has it. */
export const today = () => day(new Date());

function range(period: Period, now: Date): { from?: string; to?: string } {
  const year = now.getFullYear();
  const month = now.getMonth();
  if (period === "month") return { from: day(new Date(year, month, 1)) };
  if (period === "lastMonth")
    return { from: day(new Date(year, month - 1, 1)), to: day(new Date(year, month, 0)) };
  if (period === "quarter") return { from: day(new Date(year, month - 2, 1)) };
  if (period === "year") return { from: `${year}-01-01` };
  return {};
}

export const filtered = (f: Filters) =>
  f.q !== "" || f.period !== "all" || f.category !== null || f.direction !== null || f.unproven;

/** What Accounting is asked for a place and its filters. */
export function entryFilter(account: string | null, f: Filters, now = new Date()): EntryFilter {
  return {
    ...(account ? { account } : {}),
    ...range(f.period, now),
    ...(f.category ? { category: f.category } : {}),
    ...(f.direction ? { direction: f.direction } : {}),
    ...(f.unproven ? { proof: "none" as const } : {}),
    ...(f.tab ? { tab: f.tab } : {}),
    ...(f.q.trim() ? { q: f.q.trim() } : {}),
    sort: f.sort,
  };
}

export type CategoryNode = Category & { children: Category[] };

/** The categories as they're listed: each with its subcategories, archived ones left out. */
export function categoryTree(categories: readonly Category[]): CategoryNode[] {
  const shown = categories.filter((c) => !c.archived);
  return shown
    .filter((c) => c.parentId === null)
    .map((c) => ({ ...c, children: shown.filter((child) => child.parentId === c.id) }));
}

/** "Food: Groceries" for a subcategory, its own name for a category. */
export function categoryLabel(categories: readonly Category[], id: string | null): string | null {
  const found = categories.find((c) => c.id === id);
  if (!found) return null;
  const parent = categories.find((c) => c.id === found.parentId);
  return parent ? `${parent.name}: ${found.name}` : found.name;
}

export const TAB_KINDS: Record<Tab["kind"], { label: string; hint: string }> = {
  reimbursement: {
    label: "Reimbursements",
    hint: "An employer or client who pays back what you paid for them.",
  },
  owner: {
    label: "Owner",
    hint: "What the company and its owner owe each other: what they put in, what they take out.",
  },
  loan: { label: "Loan", hint: "Money lent or borrowed, and its repayments." },
  other: { label: "Someone", hint: "A friend, a flatmate: anyone you settle up with." },
};

/** A tab's balance in words: who owes whom. */
export function owedText(tab: Tab, money: (minor: number, currency: string) => string): string {
  const open = tab.balances.filter((b) => b.balanceMinor !== 0);
  if (!open.length) return tab.entryCount ? "Settled" : "Nothing on it yet";
  return open
    .map((b) =>
      b.balanceMinor > 0
        ? `Owes you ${money(b.balanceMinor, b.currency)}`
        : `You owe ${money(-b.balanceMinor, b.currency)}`,
    )
    .join(" · ");
}

export const ACCOUNT_KINDS: Record<Account["kind"], string> = {
  bank: "Bank account",
  savings: "Savings",
  card: "Card",
  cash: "Cash",
};

/** A day as a row shows it: "3 Jan", with the year when it isn't this one. */
export function shortDay(isoDay: string, now = new Date()): string {
  const [year, month, date] = isoDay.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(year === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function longDay(isoDay: string): string {
  const [year, month, date] = isoDay.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}
