import { Alert, AlertDescription, AlertTitle } from "@otter/ui/components/alert";
import { Button } from "@otter/ui/components/button";
import { EmptyState } from "@otter/ui/components/empty-state";
import { cn } from "@otter/ui/lib/utils";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  accountingApi,
  type Account,
  type Forecast,
  type Recurring,
  type Workspace,
} from "../shared/api";
import { shortDay } from "../shared/filters";
import { errorText, useForecast } from "../shared/hooks";
import { formatMoney } from "../shared/money";
import { useChange } from "./actions";
import { Money } from "./money";

const CADENCES: Record<Recurring["cadence"], string> = {
  weekly: "Every week",
  biweekly: "Every two weeks",
  monthly: "Every month",
  quarterly: "Every three months",
  yearly: "Every year",
};

const Section = ({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: string;
  children: ReactNode;
}) => (
  <section className="flex flex-col gap-1">
    <div className="flex justify-between px-1 pb-1 text-xs text-muted-foreground">
      <h2 className="font-medium">{title}</h2>
      {aside ? <span>{aside}</span> : null}
    </div>
    {children}
  </section>
);

const row = "flex min-h-11 items-center gap-3 border-b border-border/40 px-1 py-1.5 text-sm";

/**
 * Where the workspace's money is headed: what recurs in its ledger, when each is expected next
 * and what that leaves in each account. Nothing here is in the ledger: it is what Otter expects.
 */
export function ForecastView({
  workspace,
  accounts,
  onOpen,
}: {
  workspace: Workspace;
  accounts: readonly Account[];
  onOpen: (entry: string) => void;
}) {
  const forecast = useForecast(workspace.id);
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "";
  /** A transfer is named by where it goes, not by the account holder the bank names. */
  const titleOf = (r: Recurring | undefined, fallback = "") =>
    r?.transferAccountId
      ? `${r.amountMinor < 0 ? "To" : "From"} ${name(r.transferAccountId)}`
      : (r?.name ?? fallback);

  if (!forecast.data)
    return (
      <div className="flex flex-1 items-center justify-center">
        {forecast.error ? (
          <EmptyState
            title="The forecast can't be reached"
            description={errorText(forecast.error)}
          />
        ) : null}
      </div>
    );
  const { recurring, expected, month, today } = forecast.data;
  const on = recurring.filter((r) => !r.off);
  if (!recurring.length)
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          title="Nothing recurs here yet"
          description="Once a few months of statements are in, Otter finds what comes and goes on a rhythm (a salary, rent, subscriptions) and shows where that takes each account."
        />
      </div>
    );

  const short = forecast.data.accounts.filter((a) => a.shortOn);
  const paid = forecast.data.accounts.filter((a) => a.payday && a.leftMinor !== null);
  const set = (r: Recurring, off: boolean) =>
    change(
      () => accountingApi.setRecurring(workspace.id, r.id, off),
      off ? `Stopped expecting ${titleOf(r)}` : `Expecting ${titleOf(r)} again`,
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-7 px-6 pt-4 pb-10">
        {short.map((a) => (
          <Alert key={a.accountId} variant="warning">
            <TriangleAlertIcon />
            <AlertTitle>
              {name(a.accountId)} runs short on {shortDay(a.shortOn!)}
            </AlertTitle>
            <AlertDescription>
              It holds {formatMoney(a.balanceMinor, a.currency)} now, and what is expected takes it
              to {formatMoney(a.lowestMinor, a.currency)} by {shortDay(a.lowestOn)}.
            </AlertDescription>
          </Alert>
        ))}

        {paid.length || month.length ? (
          <div className="grid grid-cols-2 gap-3">
            {paid.map((a) => (
              <Figure
                key={a.accountId}
                label={`Left until payday · ${name(a.accountId)}`}
                value={formatMoney(a.leftMinor!, a.currency)}
                warn={a.leftMinor! < 0}
                detail={`${a.payday!.name} pays ${formatMoney(a.payday!.amountMinor, a.currency)} on ${shortDay(a.payday!.on)}`}
              />
            ))}
            {month.map((m) => (
              <Figure
                key={m.currency}
                label={`Recurring in ${monthName(today)}`}
                value={`${formatMoney(-m.seenOutMinor, m.currency)} of ${formatMoney(-m.expectedOutMinor, m.currency)} out`}
                detail={`${formatMoney(m.seenInMinor, m.currency)} of ${formatMoney(m.expectedInMinor, m.currency)} in`}
              />
            ))}
          </div>
        ) : null}

        <Section title={`Expected until ${shortDay(forecast.data.until)}`} aside="Balance after">
          {expected.length === 0 ? (
            <p className="px-1 py-3 text-sm text-muted-foreground">Nothing is expected.</p>
          ) : null}
          {expected.map((e) => (
            <div key={`${e.recurringId}:${e.on}:${e.late}`} className={row}>
              <span className="w-24 shrink-0 text-muted-foreground tabular-nums">
                {shortDay(e.on)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span className="truncate font-medium text-foreground">
                  {titleOf(
                    recurring.find((r) => r.id === e.recurringId),
                    e.name,
                  )}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {e.late
                    ? `Was due ${shortDay(on.find((r) => r.id === e.recurringId)?.nextOn ?? e.on)}, not seen yet · `
                    : ""}
                  {name(e.accountId)}
                </span>
              </span>
              <Money minor={e.amountMinor} currency={e.currency} className="font-medium" />
              <span
                className={cn(
                  "w-28 shrink-0 text-right text-xs tabular-nums",
                  e.balanceMinor < 0 ? "text-warning" : "text-muted-foreground",
                )}
              >
                {formatMoney(e.balanceMinor, e.currency)}
              </span>
            </div>
          ))}
        </Section>

        <Section title="What recurs">
          {recurring.map((r) => (
            <div key={r.id} className={cn(row, r.off && "opacity-60")}>
              <button
                type="button"
                className="-my-1 -ml-2 flex min-w-0 flex-1 cursor-pointer flex-col rounded-lg px-2 py-1 text-left leading-tight outline-none hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring"
                onClick={() => onOpen(r.lastEntryId)}
              >
                <span className="truncate font-medium text-foreground">{titleOf(r)}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {CADENCES[r.cadence]} · {name(r.accountId)} · last {shortDay(r.lastOn)}
                  {r.off ? " · not expected" : ""}
                </span>
              </button>
              <span className="flex flex-col items-end leading-tight">
                <Money minor={r.amountMinor} currency={r.currency} className="font-medium" />
                {r.varies ? (
                  <span className="text-xs text-muted-foreground">about, it varies</span>
                ) : null}
              </span>
              {writable ? (
                <Button size="xs" variant="ghost-muted" onClick={() => void set(r, !r.off)}>
                  {r.off ? "Expect again" : "Not recurring"}
                </Button>
              ) : null}
            </div>
          ))}
        </Section>
      </div>
    </div>
  );
}

const monthName = (isoDay: string) =>
  new Date(`${isoDay}T12:00:00`).toLocaleDateString(undefined, { month: "long" });

function Figure({
  label,
  value,
  detail,
  warn = false,
}: {
  label: string;
  value: string;
  detail: string;
  warn?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/60 px-4 py-3">
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "truncate text-lg font-medium tabular-nums",
          warn ? "text-warning" : "text-foreground",
        )}
      >
        {value}
      </span>
      <span className="truncate text-xs text-muted-foreground">{detail}</span>
    </div>
  );
}

/** Whether what is expected takes one of the workspace's accounts below zero. */
export const runsShort = (forecast: Forecast | undefined) =>
  Boolean(forecast?.accounts.some((a) => a.shortOn));
