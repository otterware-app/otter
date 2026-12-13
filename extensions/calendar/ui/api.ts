import type { MailAccount } from "@otter/contracts/mail-model";
import { forgetDetachedCalendars } from "./calendar-store";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { DAY, addDays, startOfDay, calendarRange, weekStart } from "./dates";
import { calendarPreferences } from "./preferences";
import { ipc, listen } from "@otter/client/bridge";
import {
  calendarKey,
  sameEvent,
  withTimes,
  type EventRef,
  type CalendarRef,
  type CalEvent,
} from "./events";

type Mailbox = Pick<MailAccount, "id" | "signedOut">;

export function retainCalendarAccounts(qc: QueryClient, mailboxes: Mailbox[]) {
  const active = new Set(
    mailboxes.filter((account) => !account.signedOut).map((account) => account.id),
  );
  forgetDetachedCalendars(active);
  for (const { queryKey } of qc.getQueryCache().findAll({ queryKey: ["calendar"] })) {
    // Lists and teammate schedules name the mailboxes, ranges name their calendars.
    const scope = queryKey[2];
    if (
      Array.isArray(scope) &&
      scope.some(
        (item: string | CalendarRef) =>
          !active.has(typeof item === "string" ? item : item.accountId),
      )
    )
      qc.removeQueries({ queryKey, exact: true });
  }
}

/**
 * Calendars and events come from core's copy (calendar-sync.ts), which answers at once and
 * says when it changes: queries stay fresh until then.
 */
export function useCalendarChanges(accounts: Mailbox[] | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (accounts) retainCalendarAccounts(qc, accounts);
  }, [accounts, qc]);
  useEffect(
    () =>
      listen("calendar:changed", () => {
        void qc.invalidateQueries({ queryKey: ["calendar", "lists"] });
        void qc.invalidateQueries({ queryKey: eventsKey });
      }),
    [qc],
  );
}

/** While the calendar is in front, core checks it hasn't missed a change. */
export function useSyncWhileShown() {
  useEffect(() => {
    const sync = () => {
      if (document.visibilityState === "visible") void ipc("calendar:sync").catch(() => {});
    };
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
}

export function useCalendarLists(accountIds: string[]) {
  return useQuery({
    queryKey: ["calendar", "lists", accountIds],
    queryFn: () => ipc("calendar:listCalendars", { accountIds }),
    enabled: accountIds.length > 0,
    staleTime: Infinity,
  });
}

/** Warms calendar lists and the current week's 4-week bucket on idle so opening Calendar is instant. */
export async function prefetchCalendar(qc: QueryClient, accountIds: string[]): Promise<void> {
  if (accountIds.length === 0) return;
  const queryKey = ["calendar", "lists", accountIds];
  const lists = await qc
    .ensureQueryData({
      queryKey,
      queryFn: () => ipc("calendar:listCalendars", { accountIds }),
      staleTime: Infinity,
    })
    .catch(() => null);
  if (!lists || qc.getQueryData(queryKey) !== lists) return;
  const prefs = calendarPreferences();
  const refs: CalendarRef[] = accountIds.flatMap((accountId) => {
    const infos = lists.find((l) => l.accountId === accountId)?.calendars ?? [];
    const groupHidden = prefs.shown[`group:${accountId}`] === false;
    return infos
      .filter((c) => {
        const key = calendarKey({ accountId, calendarId: c.id });
        return !groupHidden && (prefs.shown[key] ?? !c.hiddenByDefault);
      })
      .map((c) => ({ accountId, calendarId: c.id }));
  });
  if (refs.length === 0) return;
  const today = startOfDay(new Date());
  const { from, to } = calendarRange(
    "week",
    today,
    false,
    prefs.showWeekends,
    weekStart(prefs.weekStart),
  );
  await qc.prefetchQuery(gridRange(refs, from, to));
}

function sameList(previous: unknown, current: string[]) {
  return (
    Array.isArray(previous) &&
    previous.length === current.length &&
    previous.every((value, i) => value === current[i])
  );
}

export function useTeamEvents(accountIds: string[], emails: string[], from: number, to: number) {
  return useQuery({
    queryKey: ["calendar", "team", accountIds, emails, from, to],
    queryFn: async () => {
      const found = await ipc("calendar:schedule", {
        accountIds,
        emails,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
      });
      const events: CalEvent[] = found.flatMap(({ email, blocks }) =>
        (blocks ?? []).map((b, i) => ({
          ...withTimes(`person:${email.toLowerCase()}`, "busy", {
            id: `${email}:${i}:${b.start}`,
            title: b.title ?? "Busy",
            start: b.start,
            end: b.end,
            allDay: false,
            location: null,
            description: null,
            status: "confirmed",
            organizer: null,
            attendees: [],
            response: null,
            meetingLink: null,
            htmlLink: null,
            recurring: false,
            seriesId: null,
            reminders: [],
          }),
          teammate: email,
          readOnly: true,
        })),
      );
      return { events, schedules: found };
    },
    enabled: accountIds.length > 0 && emails.length > 0,
    placeholderData: (previous, query) =>
      sameList(query?.queryKey[2], accountIds) && sameList(query?.queryKey[3], emails)
        ? previous
        : undefined,
    staleTime: 60_000,
  });
}

export const eventsKey = ["calendar", "events"] as const;

export type CachedRange = {
  events: CalEvent[];
  failed: { accountId: string; calendarId: string; error: string }[];
};

async function fetchRange(refs: CalendarRef[], from: number, to: number): Promise<CachedRange> {
  const ranges = await ipc("calendar:listEvents", {
    calendars: refs.map(({ accountId, calendarId }) => ({ accountId, calendarId })),
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
  });
  return {
    events: ranges.flatMap((r) =>
      "error" in r ? [] : r.events.map((e) => withTimes(r.accountId, r.calendarId, e)),
    ),
    failed: ranges.flatMap((r) =>
      "error" in r ? [{ accountId: r.accountId, calendarId: r.calendarId, error: r.error }] : [],
    ),
  };
}

function range(refs: CalendarRef[], from: number, to: number) {
  return {
    queryKey: [...eventsKey, refs, from, to],
    queryFn: () => fetchRange(refs, from, to),
    staleTime: fresh,
  };
}

/** Fresh until core says it changed; a range that couldn't load is asked again (focus, retry). */
const fresh = (query: { state: { data?: CachedRange } }) =>
  query.state.data?.failed.length ? 0 : Infinity;

const BUCKET_MS = 28 * DAY;

function gridRange(refs: CalendarRef[], from: number, to: number) {
  const bucketFrom = Math.floor((from - 7 * DAY) / BUCKET_MS) * BUCKET_MS;
  const bucketTo = Math.ceil((to + 7 * DAY) / BUCKET_MS) * BUCKET_MS;
  return range(refs, bucketFrom, bucketTo);
}

/** The calendars' events in [from, to), backed by 4-week cache buckets so week/day navigation hits memory. */
export function useCalendarEvents(refs: CalendarRef[], from: number, to: number) {
  const query = useQuery({
    ...gridRange(refs, from, to),
    enabled: refs.length > 0,
    placeholderData: keepPreviousData,
  });
  const data = query.data
    ? {
        failed: query.data.failed,
        events: query.data.events.filter((e) => e.endMs > from && e.startMs < to),
      }
    : undefined;
  return { ...query, data };
}

function findCachedEvent(qc: QueryClient, ref: EventRef): CalEvent | null {
  // The freshest copy: a range not refetched since may hold a change that failed.
  const queries = qc
    .getQueryCache()
    .findAll({ queryKey: eventsKey })
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  for (const query of queries) {
    if (query.state.isInvalidated && query.state.fetchStatus === "idle") continue;
    const found = (query.state.data as CachedRange | undefined)?.events.find((e) =>
      sameEvent(e, ref),
    );
    if (found) return found;
  }
  return null;
}

/** An event in any range loaded, the grid's or the drawer's (one the grid filters out, too), kept current. */
export function useCachedEvent(ref: EventRef | null): CalEvent | null {
  const qc = useQueryClient();
  const subscribe = useCallback(
    (changed: () => void) => qc.getQueryCache().subscribe(changed),
    [qc],
  );
  return useSyncExternalStore(subscribe, () => (ref ? findCachedEvent(qc, ref) : null));
}

export function useUpcomingEvents(refs: CalendarRef[], from: number, days: number) {
  const to = addDays(new Date(from), days).getTime();
  return useQuery({
    ...range(refs, from, to),
    enabled: refs.length > 0,
    // Showing or hiding a calendar (or midnight) changes the key: keep the list until the new one.
    placeholderData: keepPreviousData,
  });
}
